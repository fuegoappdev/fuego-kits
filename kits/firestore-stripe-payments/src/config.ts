/*
 * Copyright 2020 Stripe, Inc.
 * Modified by Fuego, 2026: a function kit. The params of extension.yaml as
 * firebase-functions params, read when a function runs instead of at module
 * load; the Stripe client and the event channel start on first use; the
 * client's appInfo names the kit.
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

import { getEventarc } from 'firebase-admin/eventarc';
import {
  defineInt,
  defineSecret,
  defineString,
  select,
} from 'firebase-functions/params';
import Stripe from 'stripe';
import * as admin from './admin';

// The params of the extension's extension.yaml (0.3.12): same names, labels,
// descriptions, defaults and validation. tests/migration.test.ts checks them
// against a copy of extension.yaml. LOCATION is not a param of the kit: a
// migration turns it into the functions' region.

const collectionPath = {
  validationRegex: /^[^/]+(\/[^/]+\/[^/]+)*$/,
  validationErrorMessage:
    'Firestore collection paths must be an odd number of segments separated by slashes, e.g. "path/to/collection".',
};

export const PRODUCTS_COLLECTION = defineString('PRODUCTS_COLLECTION', {
  label: 'Products and pricing plans collection',
  description:
    'What is the path to the Cloud Firestore collection where the extension should store Stripe pricing plans?',
  default: 'products',
  input: { text: collectionPath },
});

export const CUSTOMERS_COLLECTION = defineString('CUSTOMERS_COLLECTION', {
  label: 'Customer details and subscriptions collection',
  description:
    'What is the path to the Cloud Firestore collection where the extension should store Stripe customer details? This can be the location of an existing user collection, the extension will not overwrite your existing data but rather merge the Stripe data into your existing `uid` docs.',
  default: 'customers',
  input: { text: collectionPath },
});

export const STRIPE_CONFIG_COLLECTION = defineString(
  'STRIPE_CONFIG_COLLECTION',
  {
    label: 'Stripe configuration collection',
    description:
      'What is the path to the Cloud Firestore collection where the extension should store Stripe configuration?',
    default: 'configuration',
    input: { text: collectionPath },
  },
);

export const SYNC_USERS_ON_CREATE = defineString('SYNC_USERS_ON_CREATE', {
  label: 'Sync new users to Stripe customers and Cloud Firestore',
  description:
    "Do you want to automatically sync new users to customer objects in Stripe? If set to 'Sync', the extension will create a new customer object in Stripe and add a new doc to the customer collection in Firestore when a new user signs up via Firebase Authentication. If set to 'Do not sync' (default), the extension will create the customer object \"on the fly\" with the first checkout session creation.",
  default: 'Do not sync',
  input: select({ 'Do not sync': 'Do not sync', Sync: 'Sync' }),
});

export const DELETE_STRIPE_CUSTOMERS = defineString(
  'DELETE_STRIPE_CUSTOMERS',
  {
    label: 'Automatically delete Stripe customer objects',
    description:
      "Do you want to automatically delete customer objects in Stripe? When a user is deleted in Firebase Authentication or in Cloud Firestore and set to 'Auto delete' the extension will delete their customer object in Stripe which will immediately cancel all subscriptions for the user.",
    default: 'Do not delete',
    input: select({
      'Do not delete': 'Do not delete',
      'Auto delete': 'Auto delete',
    }),
  },
);

export const STRIPE_API_KEY = defineSecret('STRIPE_API_KEY', {
  label: 'Stripe API key with restricted access',
  description:
    'What is your Stripe API key? We recommend creating a new [restricted key](https://stripe.com/docs/keys#limit-access) with write access only for the "Customers", "Checkout Sessions" and "Customer portal" resources. And read-only access for the "Subscriptions" and "Prices" resources.',
});

export const STRIPE_WEBHOOK_SECRET = defineSecret('STRIPE_WEBHOOK_SECRET', {
  label: 'Stripe webhook secret',
  description:
    'This is your signing secret for a Stripe-registered webhook. This webhook can only be registered after installation. Leave this value untouched during installation, then follow the postinstall instructions for registering your webhook and configuring this value.',
});

// A string in extension.yaml, which has no number type; an int here because
// minInstances takes a number. Fuego's installer accepts the extension's "0".
export const CREATE_CHECKOUT_SESSION_MIN_INSTANCES = defineInt(
  'CREATE_CHECKOUT_SESSION_MIN_INSTANCES',
  {
    label: 'Minimum instances for createCheckoutSession function',
    description:
      'Set the minimum number of function instances that should be always be available to create Checkout Sessions. This number can be adjusted to reduce cold starts and increase the responsiveness of Checkout Session creation requests. Suggested values are 0 or 1. Please note this setting will likely incur billing costss, see the [Firebase documentation](https://firebase.google.com/docs/functions/manage-functions#reduce_the_number_of_cold_starts) for more information.',
    default: 0,
  },
);

// Not a param of the extension. Empty keeps the functions in their region
// (the extension's LOCATION after a migration); see regionOption().
export const DATABASE_REGION = defineString('DATABASE_REGION', {
  label: 'Firestore Instance Location',
  description:
    "Where is the (default) Firestore database located? Leave empty to deploy the functions in the region chosen for them (the extension's location after a migration). Set it (for example nam5, eur3 or europe-west1) when a deploy fails because the Firestore triggers must run in a region allowed for the database's location. You can check your current database location at [https://console.cloud.google.com/firestore/databases](https://console.cloud.google.com/firestore/databases).",
  default: '',
  input: { text: { example: 'nam5' } },
});

// Not a param of the extension. A checkout document is written by the
// client; this bounds the trial it may ask for (src/checkout-fields.ts).
export const MAX_CLIENT_TRIAL_DAYS = defineInt('MAX_CLIENT_TRIAL_DAYS', {
  label: 'Longest trial a checkout may ask for (days)',
  description:
    'The most days a web subscription checkout document may set in trial_period_days. 0 (the default) accepts no trial_period_days: a checkout document that sets it gets an error. A trial also needs payment_method_collection "always", the default.',
  default: 0,
});

export interface ExtensionConfig {
  stripeSecretKey: string;
  stripeWebhookSecret?: string;
  productsCollectionPath: string;
  customersCollectionPath: string;
  stripeConfigCollectionPath?: string;
  syncUsersOnCreate: boolean;
  autoDeleteUsers: boolean;
  minCheckoutInstances: number;
  maxClientTrialDays: number;
}

// The extension's config object, same keys, each read from its param when a
// handler reads it (never at module load).
const config: ExtensionConfig = {
  get stripeSecretKey() {
    return STRIPE_API_KEY.value();
  },
  get stripeWebhookSecret() {
    return STRIPE_WEBHOOK_SECRET.value();
  },
  get productsCollectionPath() {
    return PRODUCTS_COLLECTION.value();
  },
  get customersCollectionPath() {
    return CUSTOMERS_COLLECTION.value();
  },
  get stripeConfigCollectionPath() {
    return STRIPE_CONFIG_COLLECTION.value();
  },
  get syncUsersOnCreate() {
    return SYNC_USERS_ON_CREATE.value() === 'Sync';
  },
  get autoDeleteUsers() {
    return DELETE_STRIPE_CUSTOMERS.value() === 'Auto delete';
  },
  get minCheckoutInstances() {
    return CREATE_CHECKOUT_SESSION_MIN_INSTANCES.value();
  },
  get maxClientTrialDays() {
    return MAX_CLIENT_TRIAL_DAYS.value();
  },
};

export const apiVersion = '2022-11-15';

/** The kit's version, as in package.json (tests/functions.test.ts checks it). */
export const KIT_VERSION = '0.3.12-rc.0';

let stripeClient: Stripe | undefined;

const startStripe = () =>
  (stripeClient ??= new Stripe(config.stripeSecretKey, {
    apiVersion,
    // Register extension as a Stripe plugin
    // https://stripe.com/docs/building-plugins#setappinfo
    // Fuego: the kit names itself (the extension named Invertase's plugin).
    appInfo: {
      name: 'Fuego kit firestore-stripe-payments',
      version: KIT_VERSION,
      url: 'https://github.com/fuegoappdev/fuego-kits/tree/main/kits/firestore-stripe-payments',
    },
  }));

/**
 * The extension's Stripe client, started on first use: every `stripe.<resource>`
 * read goes to the client of this instance.
 */
export const stripe: Stripe = new Proxy({} as Stripe, {
  get: (_target, property) => Reflect.get(startStripe(), property),
});

export const getEventChannel = () => {
  return (
    process.env.EVENTARC_CHANNEL &&
    getEventarc(admin.app()).channel(process.env.EVENTARC_CHANNEL, {
      allowedEventTypes: process.env.EXT_SELECTED_EVENTS,
    })
  );
};

export default config;
