/*
 * Copyright 2020 Stripe, Inc.
 * Modified by Fuego, 2026: a function kit. `admin` is the kit's ../admin
 * (firebase-admin 14 has no namespaced API); the request and response types
 * of a 2nd gen HTTPS function. src/index.ts deploys this handler (the
 * extension deployed an inline copy that answered 200 on errors): a failed
 * event answers 500, but invoice.upcoming and an event for a Stripe customer
 * that no customer document names are acknowledged with 200, nothing written.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *    https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import type { Response } from 'express';
import type { Request } from 'firebase-functions/https';
import * as admin from '../admin';
import Stripe from 'stripe';
import * as logs from '../logs';
import config, { getEventChannel, stripe } from '../config';
import {
  CustomerNotFoundError,
  createProductRecord,
  deleteProductOrPrice,
  insertInvoiceRecord,
  insertPaymentRecord,
  insertPriceRecord,
  insertTaxRateRecord,
  manageSubscriptionStatusChange,
} from '../utils';

export const handleWebhookEvents = async (
  req: Request,
  resp: Response,
) => {
  // Initialize event channel after Firebase Admin is ready
  const eventChannel = getEventChannel();

  const relevantEvents = new Set([
    'product.created',
    'product.updated',
    'product.deleted',
    'price.created',
    'price.updated',
    'price.deleted',
    'checkout.session.completed',
    'checkout.session.async_payment_succeeded',
    'checkout.session.async_payment_failed',
    'customer.subscription.created',
    'customer.subscription.updated',
    'customer.subscription.deleted',
    'tax_rate.created',
    'tax_rate.updated',
    'invoice.paid',
    'invoice.payment_succeeded',
    'invoice.payment_failed',
    'invoice.upcoming',
    'invoice.marked_uncollectible',
    'invoice.payment_action_required',
    'payment_intent.processing',
    'payment_intent.succeeded',
    'payment_intent.canceled',
    'payment_intent.payment_failed',
  ]);
  let event: Stripe.Event;

  // Instead of getting the `Stripe.Event`
  // object directly from `req.body`,
  // use the Stripe webhooks API to make sure
  // this webhook call came from a trusted source
  try {
    event = stripe.webhooks.constructEvent(
      req.rawBody,
      // @ts-ignore
      req.headers['stripe-signature'],
      config.stripeWebhookSecret,
    );
  } catch (error) {
    logs.badWebhookSecret(error);
    resp.status(401).send('Webhook Error: Invalid Secret');
    return;
  }

  if (relevantEvents.has(event.type)) {
    logs.startWebhookEventProcessing(event.id, event.type);
    try {
      switch (event.type) {
        case 'product.created':
        case 'product.updated':
          await createProductRecord(event.data.object as Stripe.Product);
          break;
        case 'price.created':
        case 'price.updated':
          await insertPriceRecord(event.data.object as Stripe.Price);
          break;
        case 'product.deleted':
          await deleteProductOrPrice(event.data.object as Stripe.Product);
          break;
        case 'price.deleted':
          await deleteProductOrPrice(event.data.object as Stripe.Price);
          break;
        case 'tax_rate.created':
        case 'tax_rate.updated':
          await insertTaxRateRecord(event.data.object as Stripe.TaxRate);
          break;
        case 'customer.subscription.created':
        case 'customer.subscription.updated':
        case 'customer.subscription.deleted':
          const subscription = event.data.object as Stripe.Subscription;
          await manageSubscriptionStatusChange(
            subscription.id,
            subscription.customer as string,
            event.type === 'customer.subscription.created',
          );
          break;
        case 'checkout.session.completed':
        case 'checkout.session.async_payment_succeeded':
        case 'checkout.session.async_payment_failed':
          const checkoutSession = event.data.object as Stripe.Checkout.Session;
          if (checkoutSession.mode === 'subscription') {
            const subscriptionId = checkoutSession.subscription as string;
            await manageSubscriptionStatusChange(
              subscriptionId,
              checkoutSession.customer as string,
              true,
            );
          } else {
            const paymentIntentId = checkoutSession.payment_intent as string;
            const paymentIntent =
              await stripe.paymentIntents.retrieve(paymentIntentId);
            await insertPaymentRecord(paymentIntent, checkoutSession);
          }
          if (checkoutSession.tax_id_collection?.enabled) {
            const customersSnap = await admin
              .firestore()
              .collection(config.customersCollectionPath)
              .where('stripeId', '==', checkoutSession.customer as string)
              .get();
            if (customersSnap.size === 1) {
              customersSnap.docs[0].ref.set(
                // @ts-ignore
                checkoutSession.customer_details,
                { merge: true },
              );
            }
          }
          break;
        case 'invoice.upcoming':
          // Fuego: an upcoming invoice has no id, so there is nothing to
          // store it under; acknowledged so that Stripe does not retry it.
          logs.webhookEventAcknowledged(event.id, event.type, 'upcoming invoice');
          resp.json({ received: true });
          return;
        case 'invoice.paid':
        case 'invoice.payment_succeeded':
        case 'invoice.payment_failed':
        case 'invoice.marked_uncollectible':
        case 'invoice.payment_action_required':
          const invoice = event.data.object as Stripe.Invoice;
          await insertInvoiceRecord(invoice);
          break;
        case 'payment_intent.processing':
        case 'payment_intent.succeeded':
        case 'payment_intent.canceled':
        case 'payment_intent.payment_failed':
          const paymentIntent = event.data.object as Stripe.PaymentIntent;
          await insertPaymentRecord(paymentIntent);
          break;
        default:
          logs.webhookHandlerError(
            new Error('Unhandled relevant event!'),
            event.id,
            event.type,
          );
      }

      if (eventChannel) {
        await eventChannel.publish({
          type: `com.stripe.v1.${event.type}`,
          data: event.data.object,
        });
      }

      logs.webhookHandlerSucceeded(event.id, event.type);
    } catch (error) {
      if (error instanceof CustomerNotFoundError) {
        // Fuego: a customer of another system (or the Dashboard) that has no
        // customer document; acknowledged so that Stripe does not retry it.
        logs.webhookEventAcknowledged(
          event.id,
          event.type,
          'no customer document',
        );
        resp.json({ received: true });
        return;
      }
      logs.webhookHandlerError(error, event.id, event.type);
      resp.status(500).json({
        error: 'Webhook handler failed. View function logs in Firebase.',
      });
      return;
    }
  }

  // Return a response to Stripe to acknowledge receipt of the event.
  resp.json({ received: true });
};
