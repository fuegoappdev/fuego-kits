/*
 * Copyright 2026 Fuego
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

// Checks on the fields of a checkout_sessions document, which the client
// writes, before anything is sent to Stripe. A document that fails them gets
// `error.message`, as any other failed checkout document. The rule (proposed,
// pending the owner's confirmation):
//
// - every line item names a price by id: only the keys of ALLOWED_LINE_ITEM_KEYS,
//   never `price_data`;
// - every price named (by `price` or a line item) exists and is active;
// - a web subscription with a trial collects a payment method
//   (`payment_method_collection` stays `always`), and the trial lasts a whole
//   number of days, at most the instance's MAX_CLIENT_TRIAL_DAYS (0, the
//   default, accepts no trial_period_days);
// - a mobile checkout takes no line items and no trial.

import type Stripe from 'stripe';

/** What a line item may hold. */
export const ALLOWED_LINE_ITEM_KEYS = [
  'price',
  'quantity',
  'adjustable_quantity',
  'tax_rates',
  'dynamic_tax_rates',
] as const;

/** The fields read here, as the checkout handler reads them. */
export interface CheckoutFields {
  client?: unknown;
  mode?: unknown;
  price?: unknown;
  quantity?: unknown;
  line_items?: unknown;
  trial_period_days?: unknown;
  payment_method_collection?: unknown;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const isPositiveInteger = (v: unknown) =>
  typeof v === 'number' && Number.isInteger(v) && v > 0;

/** The instance's settings the checks read. */
export interface CheckoutLimits {
  /** MAX_CLIENT_TRIAL_DAYS: the longest trial a web subscription may ask for. */
  maxTrialDays: number;
}

/**
 * The checks that need no Stripe call. Returns the reason the document is
 * refused, or null.
 */
export function checkCheckoutFields(
  data: CheckoutFields,
  limits: CheckoutLimits,
): string | null {
  const client = data.client ?? 'web';
  const mode = data.mode ?? 'subscription';

  if (data.price !== undefined && (typeof data.price !== 'string' || data.price === '')) {
    return 'price must be the id of a price.';
  }
  if (data.quantity !== undefined && !isPositiveInteger(data.quantity)) {
    return 'quantity must be a positive whole number.';
  }

  if (data.line_items !== undefined) {
    if (client !== 'web') {
      return `line_items is not supported with client '${client}'.`;
    }
    if (!Array.isArray(data.line_items) || data.line_items.length === 0) {
      return 'line_items must be a list of at least one item.';
    }
    for (const [i, item] of data.line_items.entries()) {
      if (!isObject(item)) return `line_items[${i}] must be an object.`;
      if ('price_data' in item) {
        return `line_items[${i}].price_data is not supported: name an existing price with price.`;
      }
      const unknown = Object.keys(item).find(
        (k) => !(ALLOWED_LINE_ITEM_KEYS as readonly string[]).includes(k),
      );
      if (unknown) return `line_items[${i}].${unknown} is not supported.`;
      if (typeof item.price !== 'string' || item.price === '') {
        return `line_items[${i}].price must be the id of a price.`;
      }
      if (item.quantity !== undefined && !isPositiveInteger(item.quantity)) {
        return `line_items[${i}].quantity must be a positive whole number.`;
      }
    }
  }

  if (data.trial_period_days !== undefined && data.trial_period_days !== null) {
    if (client === 'mobile') {
      return "trial_period_days is not supported with client 'mobile'.";
    }
    if (
      mode === 'subscription' &&
      (data.payment_method_collection ?? 'always') !== 'always'
    ) {
      return "A trial needs payment_method_collection 'always'.";
    }
    if (client === 'web' && mode === 'subscription') {
      if (limits.maxTrialDays <= 0) {
        return 'trial_period_days is not accepted (MAX_CLIENT_TRIAL_DAYS is 0).';
      }
      if (!isPositiveInteger(data.trial_period_days)) {
        return 'trial_period_days must be a positive whole number.';
      }
      if ((data.trial_period_days as number) > limits.maxTrialDays) {
        return `trial_period_days must be at most ${limits.maxTrialDays} (MAX_CLIENT_TRIAL_DAYS).`;
      }
    }
  }
  return null;
}

/** The ids of the prices the document names, each once. */
export function namedPrices(data: CheckoutFields): string[] {
  const client = data.client ?? 'web';
  const mode = data.mode ?? 'subscription';
  // Only what the handler sends to Stripe: a web session's prices, a mobile
  // subscription's price. An unknown client is refused later, as before.
  if (client !== 'web' && !(client === 'mobile' && mode === 'subscription')) {
    return [];
  }
  const ids = new Set<string>();
  if (Array.isArray(data.line_items)) {
    for (const item of data.line_items) {
      if (isObject(item) && typeof item.price === 'string') ids.add(item.price);
    }
  } else if (typeof data.price === 'string') {
    ids.add(data.price);
  }
  return [...ids];
}

/**
 * Checks that every price the document names exists and is active. Throws
 * the reason the document is refused; a Stripe error other than a missing
 * price is thrown as it is.
 */
export async function checkCheckoutPrices(
  data: CheckoutFields,
  prices: Pick<Stripe.PricesResource, 'retrieve'>,
): Promise<void> {
  for (const id of namedPrices(data)) {
    let price: Stripe.Price;
    try {
      price = await prices.retrieve(id);
    } catch (error) {
      if ((error as { code?: string })?.code === 'resource_missing') {
        throw new Error(`Price ${id} does not exist.`);
      }
      throw error;
    }
    if (!price.active) throw new Error(`Price ${id} is not active.`);
  }
}

