# Testing firestore-stripe-payments

Three levels. The first runs on every change; the second needs no Stripe
account; the third is run before every release.

## 1. Unit tests (every change)

```bash
CI=true npm test -w kits/firestore-stripe-payments
```

The build, the type check and the vitest suite. Firestore, Auth and Stripe are
fakes (`tests/helpers/`), and the Stripe client refuses every network request.

## 2. Emulator test (opt-in, no Stripe account)

`tests/emulator/payments.test.ts` runs the built kit in the Functions emulator
with the Auth and Firestore emulators. Its Stripe client talks to
[stripe-mock](https://github.com/stripe/stripe-mock) through a recording proxy.
The webhook fixtures are signed with the `stripe` library, the way Stripe signs
them.

Needs the firebase CLI, Java and stripe-mock on `PATH`. Without one of them the
test is skipped, with a line saying which is missing. stripe-mock came from
Homebrew, from Stripe's own tap:

```bash
brew install stripe/stripe-mock/stripe-mock
```

Run it:

```bash
npm run build -w kits/firestore-stripe-payments
KIT_EMULATOR=1 npm exec -w kits/firestore-stripe-payments -- vitest run
```

The default `npm test` leaves `tests/emulator/` out. On a pull request, the
`emulator-tests` label runs the CI emulator job. That job installs no
stripe-mock, so this test skips there.

What it covers:
- A bad signature answers 401 and writes nothing.
- Product and price events write their documents.
- An unknown event type and `invoice.upcoming` answer 200.
- A new user gets one Stripe customer, keyed on the uid.
- A checkout document gets a session, keyed on the document id.
- The checkout field checks (`src/checkout-fields.ts`): a document with
  `trial_period_days` above `MAX_CLIENT_TRIAL_DAYS`, a trial with
  `payment_method_collection: 'if_required'`, `price_data`, or
  `trial_period_days` with client `mobile` gets an error and reaches no Stripe
  create.
- The portal callable works for a signed-in user only.
- A subscription event writes the subscription document and the `stripeRole`
  claim.
- `Auto delete` deletes the Stripe customer and cancels the subscription.

What it cannot cover. stripe-mock is stateless and answers canned objects from
the latest API version. To make a subscription event work, the proxy edits the
subscription the kit retrieves: the event's customer, the 2022-11-15 period
fields, and a `firebaseRole` on its product. Real Stripe behaviour is the
release run below: Checkout, trials, idempotency, the portal and cancellation.

## 3. Release run in Stripe test mode (before every release)

`tests/test-mode/run.mjs` runs the built kit on the local Auth, Firestore and
Functions emulators against a real Stripe **test mode** account, under the
security rules the extension documents. Nothing is deployed, and no Firebase
project is used.

The Stripe CLI forwards the account's events to the emulated webhook:
`stripe listen --api-key <test key> --forward-to <emulated handleWebhookEvents>`.
The webhook's `STRIPE_WEBHOOK_SECRET` is the signing secret that
`stripe listen --print-secret` gives for that key, so no Dashboard endpoint is
needed.

The script checks each step and prints PASS or FAIL. One step waits for a person
to pay on Stripe's hosted Checkout page with a test card.

### Before the run

- A Stripe account in **test mode**, and its secret key (`sk_test_…`). A
  restricted key (`rk_test_…`) also works if it can write Customers, Checkout
  Sessions, the Customer portal, Products, Prices and Subscriptions. The
  script refuses any other key, live keys included.
- The key in a file **outside the repository**, for example
  `~/.config/fuego-kits/stripe-test.env`:

  ```
  STRIPE_TEST_SECRET_KEY=sk_test_…
  ```

  Or set `STRIPE_TEST_SECRET_KEY` in the environment. The key is copied only
  into `tests/test-mode/.work/`. That folder is gitignored, and the copy is
  deleted when the run ends. The key is masked in the logs.
- The default customer portal configuration saved once in test mode
  (Dashboard ▸ Settings ▸ Billing ▸ Customer portal). Without it, step 5 fails.
- The Stripe CLI, the firebase CLI and Java.
- A fresh build: `npm run build -w kits/firestore-stripe-payments`.

The run creates, or reuses, one product in the account, "Fuego kit test:
Premium", with `metadata.fuego_kit_test = firestore-stripe-payments`,
`firebaseRole = premium`, and a $15.00 monthly price.

### The run

The run goes twice, once for each `DELETE_STRIPE_CUSTOMERS` value:

```bash
STRIPE_TEST_ENV_FILE=~/.config/fuego-kits/stripe-test.env node kits/firestore-stripe-payments/tests/test-mode/run.mjs --delete=off
```

```bash
STRIPE_TEST_ENV_FILE=~/.config/fuego-kits/stripe-test.env node kits/firestore-stripe-payments/tests/test-mode/run.mjs --delete=on
```

When step 3 prints a URL, open it and pay with `4242 4242 4242 4242`, any future
expiry and any CVC. The script waits 15 minutes; `--pay-minutes=N` changes that.

### Checklist

Copy this into the release pull request, with one box per run:

| # | Step | What the script checks | off | on |
| --- | --- | --- | --- | --- |
| 1 | Product and price sync | The webhook writes `products/<id>` with `role: premium`, and the price under it (1500, `month`, active). | [ ] | [ ] |
| 2 | Checkout field checks | A document with `trial_period_days` above `MAX_CLIENT_TRIAL_DAYS`, a trial with `payment_method_collection: 'if_required'`, a `price_data` line item, and `trial_period_days` with client `mobile` each get `error.message`. None gets a session. | [ ] | [ ] |
| 3 | Checkout with a test card | A client-written `{price, success_url, cancel_url}` gets `sessionId` and `url`. The Checkout session is `complete` after the card payment. | [ ] | [ ] |
| 4 | Subscription and claim | `customers/<uid>/subscriptions/<id>` is `active`, with `role: premium` and the price reference. The user's custom claims hold `stripeRole: premium`. | [ ] | [ ] |
| 5 | Portal link | `createPortalLink` answers a `billing.stripe.com` session for the user's own customer. Without a user, it answers 401. | [ ] | [ ] |
| 6 | Cancellation | Cancelling the subscription in Stripe writes `status: canceled` and sets `stripeRole` to `null`. | [ ] | [ ] |
| 7 | User deletion | `off`: deleting the Auth user leaves the Stripe customer, which the script then deletes itself. `on`: the Stripe customer is deleted. | [ ] | [ ] |

### What the emulator run does not check

These need a deploy, which this run does not do:
- that each deployed function holds only the secrets it uses;
- a Dashboard webhook endpoint and its own signing secret;
- that the 2nd gen Auth triggers (`onUserCreated`, `onUserDeleted`) fire on a real
  project.

The unit tests check the secrets of each function (`tests/functions.test.ts`)
and the six triggers in the packed kit's manifest (`tests/migration.test.ts`,
`tests/discovery.test.ts`).

### Runs

| Date | Kit version | Where | Result | By |
| --- | --- | --- | --- | --- |
