/*
 * Copyright 2020 Stripe, Inc.
 * Modified by Fuego, 2026: a function kit. The six functions as 2nd gen
 * triggers (Auth user created and deleted, Firestore document created and
 * deleted, a callable, an HTTPS request), declared with params, secrets,
 * roles and APIs; the Admin SDK, the Stripe client and the event channel
 * start on first use instead of at module load. handleWebhookEvents runs
 * the handler of handlers/webhook-events.ts instead of an inline copy.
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

import { Timestamp } from 'firebase-admin/firestore';
import {
  onDocumentCreated,
  onDocumentDeleted,
} from 'firebase-functions/firestore';
import { HttpsError, onCall, onRequest } from 'firebase-functions/https';
import {
  onUserCreated,
  onUserDeleted as onAuthUserDeleted,
} from 'firebase-functions/identity';
import { expr } from 'firebase-functions/params';
import { requiresAPI, requiresRole } from 'firebase-functions/v2';
import Stripe from 'stripe';
import { regionOption } from '../../_common/src/region.js';
import * as admin from './admin';
import * as logs from './logs';
import config, {
  CREATE_CHECKOUT_SESSION_MIN_INSTANCES,
  CUSTOMERS_COLLECTION,
  STRIPE_API_KEY,
  STRIPE_WEBHOOK_SECRET,
} from './config';
import { stripe } from './config';
import { createCustomerRecord } from './utils';
import { handleCheckoutSessionCreation } from './handlers/checkout-session-creation';
import { handleWebhookEvents as handleWebhook } from './handlers/webhook-events';

export const KIT_ID = 'firestore-stripe-payments';

// setCustomUserClaims and getUser (the stripeRole claim, the on-the-fly
// customer's email and phone).
requiresRole('roles/firebaseauth.admin');
// The customers, checkout sessions, subscriptions, payments, products and
// prices in Cloud Firestore.
requiresRole('roles/datastore.user');
// The 2nd gen Auth and Firestore triggers are delivered by Eventarc to each
// function's Cloud Run service: the function's service account receives the
// event and invokes the service.
requiresRole('roles/eventarc.eventReceiver');
requiresRole('roles/run.invoker');
// The custom events (com.stripe.v1.*) of an instance migrated with events
// enabled. The Extensions platform granted publishing on the channel by
// itself; a kit gets no such grant.
requiresRole('roles/eventarc.publisher');
requiresAPI(
  'firestore.googleapis.com',
  'Stores the Stripe customers, subscriptions, payments, products and prices.',
);
requiresAPI(
  'identitytoolkit.googleapis.com',
  'Firebase Authentication: the user created and deleted events and the stripeRole custom claim.',
);

// Every function calls Stripe; only the webhook reads the signing secret.
const secrets = [STRIPE_API_KEY];

export const createCustomer = onUserCreated(
  { secrets },
  async (event): Promise<void> => {
    const user = event.data;
    if (!config.syncUsersOnCreate) return;
    const { email, uid, phoneNumber } = user;
    await createCustomerRecord({
      email,
      uid,
      phone: phoneNumber,
    });
  },
);

/**
 * Create a CheckoutSession or PaymentIntent based on which client is being used.
 */
export const createCheckoutSession = onDocumentCreated(
  {
    ...regionOption(),
    secrets,
    minInstances: CREATE_CHECKOUT_SESSION_MIN_INSTANCES,
    document: expr`${CUSTOMERS_COLLECTION}/{uid}/checkout_sessions/{id}`,
    database: '(default)',
  },
  async (event) => {
    if (!event.data) return;
    await handleCheckoutSessionCreation(event.data, { params: event.params });
  },
);

/**
 * Create a billing portal link
 */
export const createPortalLink = onCall(
  { secrets },
  async (request) => {
    const { data } = request;
    // Checking that the user is authenticated.
    const uid = request.auth?.uid;
    if (!uid) {
      // Throwing an HttpsError so that the client gets the error details.
      throw new HttpsError(
        'unauthenticated',
        'The function must be called while authenticated!',
      );
    }
    try {
      const {
        returnUrl: return_url,
        locale = 'auto',
        configuration,
        flow_data,
      } = data;

      // Get stripe customer id
      let customerRecord = (
        await admin
          .firestore()
          .collection(config.customersCollectionPath)
          .doc(uid)
          .get()
      ).data();

      if (!customerRecord?.stripeId) {
        // Create Stripe customer on-the-fly
        const { email, phoneNumber } = await admin.auth().getUser(uid);
        // @ts-ignore
        customerRecord = await createCustomerRecord({
          uid,
          email,
          phone: phoneNumber,
        });
      }
      // @ts-ignore
      const customer = customerRecord.stripeId;

      const params: Stripe.BillingPortal.SessionCreateParams = {
        customer,
        return_url,
        locale,
      };
      if (configuration) {
        params.configuration = configuration;
      }
      if (flow_data) {
        // Ignore type-checking because `flow_data` was added to
        // `Stripe.BillingPortal.SessionCreateParams` in
        // stripe@11.2.0 (API version 2022-12-06)
        (params as any).flow_data = flow_data;
      }
      const session = await stripe.billingPortal.sessions.create(params);
      logs.createdBillingPortalLink(uid);
      return session;
    } catch (error) {
      logs.billingPortalLinkCreationError(uid, error);
      throw new HttpsError('internal', error.message);
    }
  },
);

/**
 * A webhook handler function for the relevant Stripe events.
 *
 * Fuego: the handler of src/handlers/webhook-events.ts, which answers 500 when
 * an event fails so that Stripe sends it again. The extension deployed an
 * inline copy of it here that answered 200 to every event it could verify.
 */
export const handleWebhookEvents = onRequest(
  { secrets: [STRIPE_API_KEY, STRIPE_WEBHOOK_SECRET] },
  handleWebhook,
);

const deleteStripeCustomer = async ({
  uid,
  stripeId,
}: {
  uid: string;
  stripeId: string;
}) => {
  try {
    // Delete their customer object.
    // Deleting the customer object will immediately cancel all their active subscriptions.
    await stripe.customers.del(stripeId);
    logs.customerDeleted(stripeId);
    // Mark all their subscriptions as cancelled in Firestore.
    const update = {
      status: 'canceled',
      ended_at: Timestamp.now(),
    };
    // Set all subscription records to canceled.
    const subscriptionsSnap = await admin
      .firestore()
      .collection(config.customersCollectionPath)
      .doc(uid)
      .collection('subscriptions')
      .where('status', 'in', ['trialing', 'active'])
      .get();
    subscriptionsSnap.forEach((doc) => {
      doc.ref.set(update, { merge: true });
    });
  } catch (error) {
    logs.customerDeletionError(error, uid);
  }
};

/*
 * The `onUserDeleted` deletes their customer object in Stripe which immediately cancels all their subscriptions.
 */
export const onUserDeleted = onAuthUserDeleted({ secrets }, async (event) => {
  const user = event.data;
  if (!config.autoDeleteUsers) return;
  // Get the Stripe customer id.
  const customer = (
    await admin
      .firestore()
      .collection(config.customersCollectionPath)
      .doc(user.uid)
      .get()
  ).data();
  // If you use the `delete-user-data` extension it could be the case that the customer record is already deleted.
  // In that case, the `onCustomerDataDeleted` function below takes care of deleting the Stripe customer object.
  if (customer) {
    await deleteStripeCustomer({ uid: user.uid, stripeId: customer.stripeId });
  }
});

/*
 * The `onCustomerDataDeleted` deletes their customer object in Stripe which immediately cancels all their subscriptions.
 */
export const onCustomerDataDeleted = onDocumentDeleted(
  {
    ...regionOption(),
    secrets,
    document: expr`${CUSTOMERS_COLLECTION}/{uid}`,
    database: '(default)',
  },
  async (event) => {
    const snap = event.data;
    if (!snap) return;
    if (!config.autoDeleteUsers) return;
    const { stripeId } = snap.data();
    await deleteStripeCustomer({ uid: event.params.uid, stripeId });
  },
);
