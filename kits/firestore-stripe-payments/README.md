# Run Payments with Stripe

Syncs your Stripe products, prices, customers, subscriptions and payments with
Cloud Firestore, starts Stripe Checkout and customer portal sessions for your
signed-in users, and sets a `stripeRole` custom claim from their subscription.

This kit replaces the Firebase Extension `firestore-stripe-payments` (Run
Payments with Stripe, 0.3.12), whose repository is archived and which stops
working with Firebase Extensions on 2027-03-31. It is a port: same six
functions, same settings, same document formats, plus a few changes listed
under "What changed from the extension". See "Migrating from the extension"
below.

> **A community port.** This kit is provided as is, without warranty of any
> kind (see `LICENSE`). It is not affiliated with, endorsed or supported by
> Stripe, Invertase or Google. Payments are your responsibility: try every
> flow your app uses in Stripe test mode before you switch a live app to it.

## What it does

- **`handleWebhookEvents`** (HTTPS): the endpoint of your Stripe webhook. It
  checks each event's signature with the webhook's signing secret and copies
  products, prices, tax rates, subscriptions, invoices and payments to
  Firestore. On a subscription change it sets the user's `stripeRole` claim to
  the `firebaseRole` metadata of the subscribed product while the subscription
  is `active` or `trialing`, and to `null` otherwise.
- **`createCheckoutSession`**: when your app adds a document to
  `<CUSTOMERS_COLLECTION>/{uid}/checkout_sessions`, checks its fields (see
  "What changed from the extension"), creates a Stripe Checkout session (web)
  or the payment sheet's intents (mobile) and writes the result back to the
  document: `sessionId` and `url`, or the client secrets, or `error.message`.
- **`createPortalLink`** (callable): returns a Stripe customer portal session
  for the signed-in caller.
- **`createCustomer`**: with `SYNC_USERS_ON_CREATE` set to `Sync`, creates a
  Stripe customer for every new Firebase Authentication user. Otherwise the
  customer is created at the user's first checkout or portal link.
- **`onUserDeleted`** and **`onCustomerDataDeleted`**: with
  `DELETE_STRIPE_CUSTOMERS` set to `Auto delete`, delete the Stripe customer
  when the user, or their customer document, is deleted. Stripe then cancels
  their subscriptions at once, and the kit marks them `canceled` in Firestore.

The data paths: `<PRODUCTS_COLLECTION>/{product}` with `prices` and
`tax_rates` (at `<PRODUCTS_COLLECTION>/tax_rates/tax_rates`), and
`<CUSTOMERS_COLLECTION>/{uid}` with `checkout_sessions`, `subscriptions` (and
their `invoices`) and `payments`. The extension's documentation of every field
and client snippet applies unchanged:
[POSTINSTALL.md of the extension](https://github.com/invertase/stripe-firebase-extensions/blob/master/firestore-stripe-payments/POSTINSTALL.md),
reading `kit-<instance>-createPortalLink` where it says
`ext-<instance>-createPortalLink`.

## What it costs

- Cloud Functions (2nd gen), Cloud Firestore, Firebase Authentication and
  Secret Manager, which have associated charges beyond their no-cost tier. Your
  project must be on the Blaze (pay as you go) plan. With custom events,
  Eventarc charges apply.
- [Stripe](https://stripe.com/pricing): Stripe Payments, and Stripe Billing for
  subscriptions. You are responsible for their charges.

## Before you install

- Set up [Cloud Firestore](https://firebase.google.com/docs/firestore/quickstart#create)
  and [Firebase Authentication](https://firebase.google.com/docs/auth) with the
  sign-in methods you offer.
- In the Stripe Dashboard, create a
  [restricted key](https://stripe.com/docs/keys#limit-access) with write access
  to Customers, Checkout Sessions and Customer portal, and read access to
  Subscriptions and Prices. The mobile flows create payment intents, setup
  intents, subscriptions and ephemeral keys: give the key write access to the
  ones your app uses.
- Restrict your Firestore rules as the extension recommends: each user reads
  their own customer document, subscriptions and payments and writes only
  their own `checkout_sessions`; everyone reads products, prices and tax rates;
  no client writes them.

### Privacy

The kit sends your users' email addresses and phone numbers to Stripe, and
copies Stripe's customer, billing and payment details into Firestore. The
function logs name user ids, Stripe ids and event ids, as the extension's did,
never the API key or the signing secret.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `PRODUCTS_COLLECTION` | `products` | The collection of the Stripe products, their prices and the tax rates. |
| `CUSTOMERS_COLLECTION` | `customers` | The collection of the customer documents, one per user id. It may be an existing users collection: the kit merges into the documents. |
| `STRIPE_CONFIG_COLLECTION` | `configuration` | The collection of the kit's configuration documents (`shipping_countries`). |
| `SYNC_USERS_ON_CREATE` | `Do not sync` | `Sync` creates a Stripe customer for every new user. |
| `DELETE_STRIPE_CUSTOMERS` | `Do not delete` | `Auto delete` deletes the Stripe customer of a deleted user or customer document. |
| `STRIPE_API_KEY` | (none) | A secret: your restricted Stripe API key. |
| `STRIPE_WEBHOOK_SECRET` | (none) | A secret: the signing secret of your Stripe webhook (`whsec_…`), set after the webhook exists. |
| `CREATE_CHECKOUT_SESSION_MIN_INSTANCES` | `0` | Instances of `createCheckoutSession` kept warm (0 or 1 is usual). Warm instances are billed. |
| `DATABASE_REGION` | (empty) | Added by the kit. Where the `(default)` Firestore database is located (`nam5`, `eur3`, `europe-west1`…). Empty deploys the Firestore functions in the region chosen for the kit. Set it when a deploy says the Firestore triggers must run in a region allowed for the database: `nam5` and `nam7` deploy to `us-central1`, `eur3` to `europe-west1`. |
| `MAX_CLIENT_TRIAL_DAYS` | `0` | Added by the kit. The longest trial, in days, a web subscription checkout document may ask for with `trial_period_days`. `0` accepts none: a checkout document that sets `trial_period_days` gets an error. |

## What gets created

- Six 2nd gen functions, deployed as `kit-<instance>-<name>`:
  `handleWebhookEvents` (HTTPS), `createPortalLink` (callable),
  `createCheckoutSession` and `onCustomerDataDeleted` (a document of the
  `(default)` database created or deleted), `createCustomer` and
  `onUserDeleted` (Firebase Authentication user created and deleted events).
- A service account for the functions with the roles Firebase Authentication
  Admin (custom claims, users' email and phone), Cloud Datastore User (the
  Firestore documents), Eventarc Event Receiver and Cloud Run Invoker (they
  deliver the events) and Eventarc Publisher (custom events).
- Your API key and signing secret stay in Secret Manager. Every function reads
  the API key; only `handleWebhookEvents` reads the signing secret.

## Set up the webhook

1. In the Stripe Dashboard (Developers ▸ Webhooks), add an endpoint with the
   URL of `kit-<instance>-handleWebhookEvents` (Fuego shows it after the
   deploy; it is also in the Firebase console). Select the events the
   extension listed: `product.*`, `price.*`, `checkout.session.completed`,
   `customer.subscription.*`, `payment_intent.processing`, `.succeeded`,
   `.canceled` and `.payment_failed`, and optionally `tax_rate.created`,
   `tax_rate.updated` and the `invoice.*` events but `invoice.upcoming`
   (see below).
2. Put the endpoint's signing secret in `STRIPE_WEBHOOK_SECRET` and deploy
   again.

## Try it

In Stripe test mode, with a test API key:

1. Create a product with the metadata `firebaseRole: premium` and a monthly
   price. In a few seconds it appears in `products`, with the price under it.
2. Signed in as a test user, add a document to
   `customers/<uid>/checkout_sessions` with `price` (the price id),
   `success_url` and `cancel_url`. The kit writes `url` back; open it and pay
   with the card `4242 4242 4242 4242`.
3. The subscription appears under `customers/<uid>/subscriptions`, and the
   user's ID token carries `stripeRole: premium` once refreshed.

## Migrating from the extension

The migration in Fuego (Extensions tab, Migrate) carries every setting over,
both secrets included, and the functions keep the extension's region.

- **Remove the extension's `createCustomer`, `createCheckoutSession`,
  `onUserDeleted` and `onCustomerDataDeleted` right after the kit is
  deployed.** While both run, a checkout document is processed twice, and with
  `Sync` a new user gets two Stripe customers.
- **The webhook URL changes.** Point your Stripe endpoint at the kit's
  `handleWebhookEvents` URL (Stripe lets you edit an endpoint's URL; its API
  version stays). A second endpoint works too, but create it with the API
  version of the old one: the kit reads events in the shape of Stripe's API
  version `2022-11-15`. In the same step, remove `invoice.upcoming` from the
  endpoint's events: the kit answers 500 to every event that fails, and Stripe
  retries failing events for days and may disable an endpoint that keeps
  failing. For the same reason, if the Stripe account also serves customers
  that have no document in `CUSTOMERS_COLLECTION` (created by another system
  or in the Dashboard), their subscription, invoice and payment events fail
  too: send the kit only the events it should handle, or watch the
  endpoint's failures in the Stripe Dashboard.
- **The callable's name changes.** An app that calls
  `ext-<instance>-createPortalLink` must call `kit-<instance>-createPortalLink`
  (in the kit's region). An app that only writes `checkout_sessions`
  documents, as the `@invertase/firestore-stripe-payments` client SDK does,
  needs no change.
- If `STRIPE_WEBHOOK_SECRET` is bound to a secret, that secret must exist
  before the deploy, even while you have no webhook yet.
- The Authentication triggers are now the 2nd gen user created and deleted
  events, which Firebase lists as Preview. Whether they need Identity Platform
  on your project has not been checked yet; watch the first deploy. With the
  default settings the kit does not depend on them.
- Custom events keep their types (`com.stripe.v1.<event type>`); whether
  their consumers keep receiving them from the kit has not been checked yet.

## What changed from the extension

- It is an npm package (`@fuegoapp/kit-firestore-stripe-payments`) deployed as
  a function kit, on 2nd gen Cloud Functions and Node.js 22 (the extension: 1st
  gen, Node.js 20). Dependencies: `firebase-functions` 7 and `firebase-admin`
  14; the Stripe client stays `stripe` 11.15.0 and the Stripe API version stays
  `2022-11-15`.
- The Authentication functions use the 2nd gen events
  (`google.firebase.auth.user.v2.created` / `deleted`), the Firestore functions
  `onDocumentCreated` / `onDocumentDeleted`, and `createPortalLink` is a 2nd
  gen callable.
- `CREATE_CHECKOUT_SESSION_MIN_INSTANCES` is a number setting; the extension's
  `0` or `1` carry over.
- `DATABASE_REGION` is new (see Settings). Empty, the functions deploy where
  the extension's did.
- `MAX_CLIENT_TRIAL_DAYS` is new (see Settings). If your app writes
  `trial_period_days` in its checkout documents, set it to the longest trial
  you offer before you switch: at `0` those checkouts get an error.
- The Stripe client and the custom events channel start at the first call
  instead of when the functions load.
- **A webhook event that fails answers 500**, so Stripe sends it again (for
  up to three days in live mode): a Firestore or Stripe error, or an event for
  a Stripe customer with no customer document. The extension answered 200 and
  the event was lost. A bad signature still answers 401, and an event type the
  kit does not handle 200. `invoice.upcoming` events carry no invoice id, so
  the kit cannot store them and they fail every time: leave them out of the
  endpoint's events (the extension listed them, and dropped them silently).
- **Every Stripe create call carries an idempotency key**, so an event
  delivered twice creates one Stripe object: a customer is keyed
  `firebase-customer-<uid>`, and a mobile payment intent, setup intent or
  subscription the checkout document's id (the web Checkout session already
  was). Stripe keeps a key for 24 hours, so the kit also reads the customer
  document again before it creates a customer, and creates none when it
  already names one. A key sent again within 24 hours with different
  parameters makes Stripe refuse the call, which then fails as any other
  Stripe error does.
- **The fields of a checkout document are checked before anything is created
  in Stripe** (a proposed rule, to be confirmed before the first release):
  - a line item holds only `price` (the id of a price), `quantity` (a
    positive whole number), `adjustable_quantity`, `tax_rates` and
    `dynamic_tax_rates`; `price_data` is not accepted;
  - every price named, by `price` or by a line item, must exist and be
    active;
  - a web subscription with `trial_period_days` must keep
    `payment_method_collection` at `always`, its default, and the trial must
    be a whole number of days no longer than `MAX_CLIENT_TRIAL_DAYS` (`0`,
    the default, accepts no `trial_period_days`);
  - a mobile checkout takes neither `line_items` nor `trial_period_days` (a
    mobile trial never completed in the extension).

  A document that fails gets `error.message`, as any failed checkout
  document did. Create the prices you sell in the Stripe Dashboard and name
  them by id.
- The Stripe client identifies itself to Stripe as `Fuego kit
  firestore-stripe-payments` and the kit's version (the extension's named
  Invertase's plugin).
- The functions run as a service account holding only the roles listed above,
  and each binds only the secrets it reads.
- Tests were added next to the extension's own unit tests (ported from jest to
  vitest): every webhook event type, the checkout session on web and mobile,
  the portal link, customer creation and deletion, and the settings against
  the extension's.

## How to remove it

Uninstall the kit from Fuego's Kit Store, or delete its functions with
`firebase functions:delete` and remove its entry from `firebase.json`. Delete
the webhook endpoint in the Stripe Dashboard. Your Firestore documents, your
Stripe customers and their subscriptions stay as they are.

## License

Apache-2.0. A port of the Firebase Extension `firestore-stripe-payments` 0.3.12
by Invertase, with Stripe, Inc.'s licence headers (see `NOTICE`).
