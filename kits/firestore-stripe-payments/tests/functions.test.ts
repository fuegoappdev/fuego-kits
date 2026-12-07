// Characterization of the five functions other than the webhook, through
// the exported 2nd gen functions (`.run`): the Stripe calls with their exact
// parameters and options, the Firestore writes and the errors, as the
// extension 0.3.12 does them.
import { HttpsError } from "firebase-functions/https";
import pkg from "../package.json";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDocRef, FakeDocSnapshot } from "./helpers/fake-firestore";
import { newState, NOW, NOW_TS, price, setInstanceEnv, settle, type KitState } from "./helpers/kit";

const h = vi.hoisted(() => ({ state: undefined as unknown as KitState }));

vi.mock("../src/admin", () => ({
    app: () => ({ name: "[DEFAULT]" }),
    firestore: () => h.state.db,
    auth: () => h.state.auth,
}));
vi.mock("firebase-admin/eventarc", () => ({
    getEventarc: () => ({ channel: () => ({ publish: async () => undefined }) }),
}));
vi.mock("firebase-functions", async (importOriginal) => ({
    ...((await importOriginal()) as object),
    logger: {
        log: (...args: unknown[]) => void h.state.logs.push(args.join(" ")),
        error: (...args: unknown[]) => void h.state.logs.push(args.join(" ")),
    },
}));
vi.mock("stripe", async (importOriginal) => {
    const Real = ((await importOriginal()) as { default: never }).default;
    const { makeFakeStripe } = await import("./helpers/fake-stripe");
    const fake = makeFakeStripe(Real);
    h.state.stripe = fake;
    function FakeStripeConstructor(key: string, options: unknown) {
        h.state.stripeConstructed.push({ key, options });
        return fake.client;
    }
    return { default: FakeStripeConstructor };
});

h.state = newState();
setInstanceEnv();
const kit = await import("../src/index");
const constructedAtImport = h.state.stripeConstructed.length;

const stripe = () => h.state.stripe!;

beforeAll(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
});
afterAll(() => vi.useRealTimers());

beforeEach(() => {
    h.state = newState(h.state);
    setInstanceEnv();
});

const CHECKOUT = "customers/uid_1/checkout_sessions/cs_doc_1";

function seedCustomer() {
    h.state.db.seed("customers/uid_1", { email: "ada@example.com", stripeId: "cus_1" });
    h.state.auth.add({ uid: "uid_1", email: "ada@example.com", phoneNumber: "+390000000" });
}

/** Writes the checkout document and runs createCheckoutSession on it. */
async function createCheckout(data: Record<string, unknown>) {
    h.state.db.seed(CHECKOUT, data);
    const ref = new FakeDocRef(h.state.db, CHECKOUT);
    await kit.createCheckoutSession.run({ data: new FakeDocSnapshot(ref, data), params: { uid: "uid_1", id: "cs_doc_1" } } as never);
    await settle();
    return h.state.db.dump()[CHECKOUT] as Record<string, unknown>;
}

const urls = { success_url: "https://example.com/ok", cancel_url: "https://example.com/cancel" };

/** The session parameters the extension sends for a plain subscription checkout. */
const webDefaults = {
    billing_address_collection: "required",
    shipping_address_collection: { allowed_countries: [] },
    shipping_rates: [],
    customer: "cus_1",
    customer_update: {},
    line_items: [{ price: "price_monthly", quantity: 1 }],
    mode: "subscription",
    ...urls,
    locale: "auto",
    after_expiration: {},
    consent_collection: {},
    phone_number_collection: {},
    payment_method_collection: "always",
    subscription_data: { metadata: {}, default_tax_rates: [] },
    allow_promotion_codes: false,
};

/** The Stripe calls other than the price checks. */
const sent = () => stripe().calls.filter((c) => c.method !== "prices.retrieve");

const session = { id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1" };

describe("the Stripe client", () => {
    it("is not started when the code loads", () => {
        expect(constructedAtImport).toBe(0);
    });

    it("starts on first use with the instance's key and the pinned API version", async () => {
        seedCustomer();
        stripe().when("checkout.sessions.create", () => session);
        await createCheckout({ price: "price_monthly", ...urls });
        expect(h.state.stripeConstructed).toEqual([
            {
                key: "rk_test_kit",
                options: {
                    apiVersion: "2022-11-15",
                    appInfo: {
                        name: "Fuego kit firestore-stripe-payments",
                        version: pkg.version,
                        url: "https://github.com/fuegoappdev/fuego-kits/tree/main/kits/firestore-stripe-payments",
                    },
                },
            },
        ]);
    });

    it("names the kit's version as package.json does", async () => {
        const { KIT_VERSION } = await import("../src/config");
        expect(KIT_VERSION).toBe(pkg.version);
    });
});

describe("secrets", () => {
    const keys = (fn: unknown) =>
        ((fn as { __endpoint: { secretEnvironmentVariables?: Array<{ key: string }> } }).__endpoint.secretEnvironmentVariables ?? []).map((s) => s.key);

    it("the webhook binds the API key and the signing secret", () => {
        expect(keys(kit.handleWebhookEvents)).toEqual(["STRIPE_API_KEY", "STRIPE_WEBHOOK_SECRET"]);
    });

    it.each(["createCustomer", "createCheckoutSession", "createPortalLink", "onUserDeleted", "onCustomerDataDeleted"] as const)(
        "%s binds the API key only",
        (name) => {
            expect(keys(kit[name])).toEqual(["STRIPE_API_KEY"]);
        },
    );
});

describe("createCustomer", () => {
    const user = { uid: "uid_1", email: "ada@example.com", phoneNumber: "+390000000" };

    it("does nothing while new users are not synced", async () => {
        await kit.createCustomer.run({ data: user } as never);
        expect(stripe().calls).toEqual([]);
        expect(h.state.db.writes).toEqual([]);
    });

    it("with Sync, creates the Stripe customer and the mapping document", async () => {
        setInstanceEnv({ SYNC_USERS_ON_CREATE: "Sync" });
        stripe().when("customers.create", () => ({ id: "cus_new", email: "ada@example.com", livemode: false }));
        await kit.createCustomer.run({ data: user } as never);
        expect(stripe().calls).toEqual([
            {
                method: "customers.create",
                args: [{ metadata: { firebaseUID: "uid_1" }, email: "ada@example.com", phone: "+390000000" }, { idempotencyKey: "firebase-customer-uid_1" }],
            },
        ]);
        expect(h.state.db.plainWrites()).toEqual([
            {
                op: "set",
                path: "customers/uid_1",
                merge: true,
                data: { email: "ada@example.com", stripeId: "cus_new", stripeLink: "https://dashboard.stripe.com/test/customers/cus_new", phone: "+390000000" },
            },
        ]);
    });

    it("a live mode customer links to the live dashboard; no email or phone are sent when the user has none", async () => {
        setInstanceEnv({ SYNC_USERS_ON_CREATE: "Sync" });
        stripe().when("customers.create", () => ({ id: "cus_live", email: null, livemode: true }));
        await kit.createCustomer.run({ data: { uid: "uid_2" } } as never);
        expect(stripe().calls[0]!.args).toEqual([{ metadata: { firebaseUID: "uid_2" } }, { idempotencyKey: "firebase-customer-uid_2" }]);
        expect(h.state.db.plainWrites()[0]!.data).toEqual({ email: null, stripeId: "cus_live", stripeLink: "https://dashboard.stripe.com/customers/cus_live" });
    });

    it("a user who already has a Stripe customer gets no second one", async () => {
        setInstanceEnv({ SYNC_USERS_ON_CREATE: "Sync" });
        h.state.db.seed("customers/uid_1", { email: "ada@example.com", stripeId: "cus_1" });
        await kit.createCustomer.run({ data: user } as never);
        await kit.createCustomer.run({ data: user } as never);
        expect(stripe().calls).toEqual([]);
        expect(h.state.db.writes).toEqual([]);
    });

    it("the same event delivered twice sends the same idempotency key", async () => {
        setInstanceEnv({ SYNC_USERS_ON_CREATE: "Sync" });
        // As if the mapping of the first delivery had not been written: the second creates again.
        stripe().when("customers.create", () => ({ id: "cus_new", email: "ada@example.com", livemode: false }));
        await kit.createCustomer.run({ data: user } as never);
        h.state.db.docs.delete("customers/uid_1");
        await kit.createCustomer.run({ data: user } as never);
        expect(stripe().calls.map((c) => c.args[1])).toEqual([{ idempotencyKey: "firebase-customer-uid_1" }, { idempotencyKey: "firebase-customer-uid_1" }]);
    });

    it("a Stripe failure is logged and writes nothing", async () => {
        setInstanceEnv({ SYNC_USERS_ON_CREATE: "Sync" });
        stripe().when("customers.create", () => {
            throw new Error("card_declined");
        });
        await kit.createCustomer.run({ data: user } as never);
        expect(h.state.db.writes).toEqual([]);
    });
});

describe("createCheckoutSession, web", () => {
    beforeEach(() => {
        seedCustomer();
        stripe().when("prices.retrieve", (id: string) => price({ id }));
    });

    it("creates a subscription checkout keyed on the document id and writes the session back", async () => {
        stripe().when("checkout.sessions.create", () => session);
        const doc = await createCheckout({ price: "price_monthly", ...urls });
        expect(sent()).toEqual([{ method: "checkout.sessions.create", args: [webDefaults, { idempotencyKey: "cs_doc_1" }] }]);
        expect(h.state.db.plainWrites()).toEqual([
            { op: "set", path: CHECKOUT, merge: true, data: { client: "web", mode: "subscription", sessionId: "cs_test_1", url: session.url, created: NOW_TS } },
        ]);
        expect(doc).toMatchObject({ sessionId: "cs_test_1", url: session.url });
    });

    it("passes the client's line items, trial and session options as they are", async () => {
        setInstanceEnv({ MAX_CLIENT_TRIAL_DAYS: "30" });
        stripe().when("prices.retrieve", (id: string) => (id === "price_setup" ? price({ id, type: "one_time", recurring: null }) : price({ id })));
        stripe().when("checkout.sessions.create", () => session);
        const line_items = [
            { price: "price_monthly", quantity: 2, tax_rates: ["txr_1"] },
            { price: "price_setup", quantity: 1, adjustable_quantity: { enabled: true, minimum: 1, maximum: 3 } },
        ];
        await createCheckout({
            ...urls,
            line_items,
            trial_period_days: 30,
            metadata: { campaign: "winter" },
            payment_method_types: ["card"],
            promotion_code: "promo_1",
            client_reference_id: "ref_1",
            expires_at: 1_800_000_000,
            locale: "it",
        });
        const [params, options] = sent()[0]!.args as [Record<string, unknown>, unknown];
        expect(options).toEqual({ idempotencyKey: "cs_doc_1" });
        expect(params).toEqual({
            ...webDefaults,
            line_items,
            subscription_data: { metadata: { campaign: "winter" }, trial_period_days: 30, default_tax_rates: [] },
            payment_method_types: ["card"],
            discounts: [{ promotion_code: "promo_1" }],
            allow_promotion_codes: undefined,
            client_reference_id: "ref_1",
            expires_at: 1_800_000_000,
            locale: "it",
        });
        expect(params).not.toHaveProperty("allow_promotion_codes");
    });

    it("checks each price named, once, before anything is created", async () => {
        h.state.db.docs.delete("customers/uid_1");
        stripe().when("customers.create", () => ({ id: "cus_new", email: "ada@example.com", livemode: false }));
        stripe().when("checkout.sessions.create", () => session);
        await createCheckout({ ...urls, line_items: [{ price: "price_monthly" }, { price: "price_setup" }, { price: "price_monthly", quantity: 2 }] });
        expect(stripe().calls.map((c) => [c.method, c.args[0]])).toEqual([
            ["prices.retrieve", "price_monthly"],
            ["prices.retrieve", "price_setup"],
            ["customers.create", { metadata: { firebaseUID: "uid_1" }, email: "ada@example.com", phone: "+390000000" }],
            ["checkout.sessions.create", expect.objectContaining({ customer: "cus_new" })],
        ]);
    });

    it("a one-time payment carries the metadata on the payment intent, and an invoice on request", async () => {
        stripe().when("checkout.sessions.create", () => session);
        await createCheckout({ price: "price_once", mode: "payment", metadata: { order: "42" }, setup_future_usage: "off_session", invoice_creation: true, ...urls });
        const [params] = sent()[0]!.args as [Record<string, unknown>];
        const { payment_method_collection: _p, subscription_data: _s, ...rest } = webDefaults;
        expect(params).toEqual({
            ...rest,
            line_items: [{ price: "price_once", quantity: 1 }],
            mode: "payment",
            payment_intent_data: { metadata: { order: "42" }, setup_future_usage: "off_session" },
            invoice_creation: { enabled: true },
        });
    });

    it("automatic tax and tax ID collection let Stripe update the customer", async () => {
        stripe().when("checkout.sessions.create", () => session);
        await createCheckout({ price: "price_monthly", automatic_tax: true, tax_id_collection: true, ...urls });
        expect(sent()[0]!.args[0]).toEqual({
            ...webDefaults,
            customer_update: { name: "auto", address: "auto", shipping: "auto" },
            subscription_data: { metadata: {} },
            automatic_tax: { enabled: true },
            tax_id_collection: { enabled: true },
        });
    });

    it("shipping countries come from the configuration collection", async () => {
        h.state.db.seed("configuration/shipping_countries", { allowed_countries: ["IT", "FR"] });
        stripe().when("checkout.sessions.create", () => session);
        await createCheckout({ price: "price_monthly", collect_shipping_address: true, ...urls });
        expect(sent()[0]!.args[0]).toMatchObject({ shipping_address_collection: { allowed_countries: ["IT", "FR"] } });
    });

    it("a user with no Stripe customer gets one on the fly, keyed on the user id", async () => {
        h.state.db.docs.delete("customers/uid_1");
        stripe().when("customers.create", () => ({ id: "cus_new", email: "ada@example.com", livemode: false }));
        stripe().when("checkout.sessions.create", () => session);
        await createCheckout({ price: "price_monthly", ...urls });
        expect(sent().map((c) => c.method)).toEqual(["customers.create", "checkout.sessions.create"]);
        expect(sent()[0]!.args).toEqual([
            { metadata: { firebaseUID: "uid_1" }, email: "ada@example.com", phone: "+390000000" },
            { idempotencyKey: "firebase-customer-uid_1" },
        ]);
        expect(sent()[1]!.args[0]).toMatchObject({ customer: "cus_new" });
        expect(h.state.db.plainWrites()[0]).toMatchObject({ path: "customers/uid_1", data: { stripeId: "cus_new" } });
    });

    it("a refused document gets the reason in error.message, and nothing is created in Stripe", async () => {
        h.state.db.docs.delete("customers/uid_1");
        await createCheckout({ ...urls, line_items: [{ price_data: { currency: "eur", unit_amount: 1, product: "prod_premium" }, quantity: 1 }] });
        expect(stripe().calls).toEqual([]);
        expect(h.state.db.plainWrites()).toEqual([
            { op: "set", path: CHECKOUT, merge: true, data: { error: { message: "line_items[0].price_data is not supported: name an existing price with price." } } },
        ]);
    });

    it("a web trial that does not collect a payment method is refused", async () => {
        await createCheckout({ price: "price_monthly", trial_period_days: 14, payment_method_collection: "if_required", ...urls });
        expect(stripe().calls).toEqual([]);
        expect(h.state.db.plainWrites()[0]!.data).toEqual({ error: { message: "A trial needs payment_method_collection 'always'." } });
    });

    it("a trial is refused while MAX_CLIENT_TRIAL_DAYS is 0, the default", async () => {
        await createCheckout({ price: "price_monthly", trial_period_days: 14, ...urls });
        expect(stripe().calls).toEqual([]);
        expect(h.state.db.plainWrites()[0]!.data).toEqual({ error: { message: "trial_period_days is not accepted (MAX_CLIENT_TRIAL_DAYS is 0)." } });
    });

    it("a trial longer than MAX_CLIENT_TRIAL_DAYS is refused", async () => {
        setInstanceEnv({ MAX_CLIENT_TRIAL_DAYS: "14" });
        await createCheckout({ price: "price_monthly", trial_period_days: 365, ...urls });
        expect(stripe().calls).toEqual([]);
        expect(h.state.db.plainWrites()[0]!.data).toEqual({ error: { message: "trial_period_days must be at most 14 (MAX_CLIENT_TRIAL_DAYS)." } });
    });

    it("a price that does not exist is refused", async () => {
        stripe().when("prices.retrieve", (id: string) => {
            throw Object.assign(new Error(`No such price: '${id}'`), { code: "resource_missing" });
        });
        await createCheckout({ price: "price_gone", ...urls });
        expect(sent()).toEqual([]);
        expect(h.state.db.plainWrites()[0]!.data).toEqual({ error: { message: "Price price_gone does not exist." } });
    });

    it("a Stripe error is written to the document", async () => {
        stripe().when("checkout.sessions.create", () => {
            throw new Error("No such price: 'price_gone'");
        });
        const doc = await createCheckout({ price: "price_gone", ...urls });
        expect(h.state.db.plainWrites()).toEqual([{ op: "set", path: CHECKOUT, merge: true, data: { error: { message: "No such price: 'price_gone'" } } }]);
        expect(doc).toMatchObject({ error: { message: "No such price: 'price_gone'" } });
    });

    it("an unknown client is refused in the document", async () => {
        await createCheckout({ client: "desktop", price: "price_monthly", ...urls });
        expect(sent()).toEqual([]);
        expect(h.state.db.plainWrites()).toEqual([
            { op: "set", path: CHECKOUT, merge: true, data: { error: { message: "Client desktop is not supported. Only 'web' or ' mobile' is supported!" } } },
        ]);
    });
});

describe("createCheckoutSession, mobile", () => {
    beforeEach(() => {
        seedCustomer();
        stripe().when("prices.retrieve", (id: string) => price({ id }));
        stripe().when("ephemeralKeys.create", () => ({ secret: "ek_secret" }));
    });

    const ephemeralKey = { method: "ephemeralKeys.create", args: [{ customer: "cus_1" }, { apiVersion: "2022-11-15" }] };
    /** Each create is keyed on the checkout document's id, as the web checkout session is. */
    const idempotency = { idempotencyKey: "cs_doc_1" };

    it("payment: creates a payment intent of the client's amount and returns its secrets", async () => {
        stripe().when("paymentIntents.create", () => ({ id: "pi_1", client_secret: "pi_secret" }));
        await createCheckout({ client: "mobile", mode: "payment", amount: 1000, currency: "eur" });
        expect(sent()).toEqual([
            {
                method: "paymentIntents.create",
                args: [{ amount: 1000, currency: "eur", customer: "cus_1", metadata: {}, automatic_payment_methods: { enabled: true } }, idempotency],
            },
            ephemeralKey,
        ]);
        expect(h.state.db.plainWrites()).toEqual([
            {
                op: "set",
                path: CHECKOUT,
                merge: true,
                data: {
                    client: "mobile",
                    mode: "payment",
                    customer: "cus_1",
                    created: NOW_TS,
                    ephemeralKeySecret: "ek_secret",
                    paymentIntentClientSecret: "pi_secret",
                    setupIntentClientSecret: null,
                },
            },
        ]);
    });

    it("payment with payment method types sends them in place of automatic payment methods", async () => {
        stripe().when("paymentIntents.create", () => ({ client_secret: "pi_secret" }));
        await createCheckout({ client: "mobile", mode: "payment", amount: 500, currency: "usd", payment_method_types: ["card"], setup_future_usage: "on_session" });
        expect(sent()[0]!.args).toEqual([
            { amount: 500, currency: "usd", customer: "cus_1", metadata: {}, setup_future_usage: "on_session", payment_method_types: ["card"] },
            idempotency,
        ]);
    });

    it("the same document processed twice sends the same idempotency key", async () => {
        stripe().when("paymentIntents.create", () => ({ id: "pi_1", client_secret: "pi_secret" }));
        await createCheckout({ client: "mobile", mode: "payment", amount: 1000, currency: "eur" });
        await createCheckout({ client: "mobile", mode: "payment", amount: 1000, currency: "eur" });
        const creates = sent().filter((c) => c.method === "paymentIntents.create");
        expect(creates.map((c) => c.args[1])).toEqual([idempotency, idempotency]);
    });

    it("payment without an amount or a currency is refused in the document", async () => {
        await createCheckout({ client: "mobile", mode: "payment", amount: 1000 });
        expect(sent()).toEqual([]);
        expect(h.state.db.plainWrites()[0]!.data).toEqual({ error: { message: "When using 'client:mobile' and 'mode:payment' you must specify amount and currency!" } });
    });

    it("setup: creates a setup intent for cards by default", async () => {
        stripe().when("setupIntents.create", () => ({ client_secret: "seti_secret" }));
        await createCheckout({ client: "mobile", mode: "setup" });
        expect(sent()).toEqual([{ method: "setupIntents.create", args: [{ customer: "cus_1", metadata: {}, payment_method_types: ["card"] }, idempotency] }, ephemeralKey]);
        expect(h.state.db.plainWrites()[0]!.data).toMatchObject({ paymentIntentClientSecret: null, setupIntentClientSecret: "seti_secret" });
    });

    it("subscription: creates an incomplete subscription and returns its first payment's secret", async () => {
        stripe().when("subscriptions.create", () => ({ id: "sub_1", latest_invoice: { payment_intent: { client_secret: "pi_sub_secret" } } }));
        await createCheckout({ client: "mobile", mode: "subscription", price: "price_monthly" });
        expect(sent()).toEqual([
            {
                method: "subscriptions.create",
                args: [
                    {
                        customer: "cus_1",
                        items: [{ price: "price_monthly" }],
                        trial_period_days: undefined,
                        payment_behavior: "default_incomplete",
                        expand: ["latest_invoice.payment_intent"],
                        // The extension stores the checkout document's id under this name.
                        metadata: { firebaseUserUID: "cs_doc_1" },
                    },
                    idempotency,
                ],
            },
            ephemeralKey,
        ]);
        expect(h.state.db.plainWrites()[0]!.data).toMatchObject({ mode: "subscription", paymentIntentClientSecret: "pi_sub_secret" });
    });

    it("subscription with a trial is refused before anything is created", async () => {
        // The extension created the trialing subscription, then failed to read
        // its first payment's secret, which a trial does not have.
        await createCheckout({ client: "mobile", mode: "subscription", price: "price_monthly", trial_period_days: 7 });
        expect(stripe().calls).toEqual([]);
        expect(h.state.db.plainWrites()).toEqual([
            { op: "set", path: CHECKOUT, merge: true, data: { error: { message: "trial_period_days is not supported with client 'mobile'." } } },
        ]);
    });

    it("subscription to an inactive price is refused", async () => {
        stripe().when("prices.retrieve", (id: string) => price({ id, active: false }));
        await createCheckout({ client: "mobile", mode: "subscription", price: "price_old" });
        expect(sent()).toEqual([]);
        expect(h.state.db.plainWrites()[0]!.data).toEqual({ error: { message: "Price price_old is not active." } });
    });

    it("payment and setup name no price, and none is checked", async () => {
        stripe().when("paymentIntents.create", () => ({ client_secret: "pi_secret" }));
        stripe().when("setupIntents.create", () => ({ client_secret: "seti_secret" }));
        await createCheckout({ client: "mobile", mode: "payment", amount: 1000, currency: "eur", price: "price_monthly" });
        await createCheckout({ client: "mobile", mode: "setup" });
        expect(stripe().calls.map((c) => c.method)).not.toContain("prices.retrieve");
    });

    it("an unknown mode is refused in the document", async () => {
        await createCheckout({ client: "mobile", mode: "donation" });
        expect(sent()).toEqual([]);
        expect(h.state.db.plainWrites()[0]!.data).toEqual({ error: { message: "Mode 'donation is not supported for 'client:mobile'!" } });
    });
});

describe("createPortalLink", () => {
    const portal = { id: "bps_1", url: "https://billing.stripe.com/p/session/bps_1" };

    it("refuses an unauthenticated call", async () => {
        const call = kit.createPortalLink.run({ data: { returnUrl: "https://example.com" } } as never);
        await expect(call).rejects.toBeInstanceOf(HttpsError);
        await expect(call).rejects.toMatchObject({ code: "unauthenticated", message: "The function must be called while authenticated!" });
        expect(stripe().calls).toEqual([]);
    });

    it("creates a portal session for the caller's customer", async () => {
        seedCustomer();
        stripe().when("billingPortal.sessions.create", () => portal);
        const result = await kit.createPortalLink.run({ auth: { uid: "uid_1" }, data: { returnUrl: "https://example.com/account" } } as never);
        expect(result).toEqual(portal);
        expect(stripe().calls).toEqual([
            { method: "billingPortal.sessions.create", args: [{ customer: "cus_1", return_url: "https://example.com/account", locale: "auto" }] },
        ]);
    });

    it("passes a configuration, a locale and a flow", async () => {
        seedCustomer();
        stripe().when("billingPortal.sessions.create", () => portal);
        const flow_data = { type: "subscription_cancel", subscription_cancel: { subscription: "sub_1" } };
        await kit.createPortalLink.run({ auth: { uid: "uid_1" }, data: { returnUrl: "https://example.com", locale: "it", configuration: "bpc_1", flow_data } } as never);
        expect(stripe().calls[0]!.args).toEqual([{ customer: "cus_1", return_url: "https://example.com", locale: "it", configuration: "bpc_1", flow_data }]);
    });

    it("creates the Stripe customer on the fly", async () => {
        h.state.auth.add({ uid: "uid_1", email: "ada@example.com" });
        stripe().when("customers.create", () => ({ id: "cus_new", email: "ada@example.com", livemode: false }));
        stripe().when("billingPortal.sessions.create", () => portal);
        await kit.createPortalLink.run({ auth: { uid: "uid_1" }, data: { returnUrl: "https://example.com" } } as never);
        expect(stripe().calls.map((c) => c.method)).toEqual(["customers.create", "billingPortal.sessions.create"]);
        expect(stripe().calls[1]!.args[0]).toMatchObject({ customer: "cus_new" });
    });

    it("a Stripe error becomes an internal error with its message", async () => {
        seedCustomer();
        stripe().when("billingPortal.sessions.create", () => {
            throw new Error("No configuration provided");
        });
        const call = kit.createPortalLink.run({ auth: { uid: "uid_1" }, data: { returnUrl: "https://example.com" } } as never);
        await expect(call).rejects.toMatchObject({ code: "internal", message: "No configuration provided" });
    });
});

describe("deleting a user", () => {
    beforeEach(() => {
        h.state.db.seed("customers/uid_1", { stripeId: "cus_1" });
        h.state.db.seed("customers/uid_1/subscriptions/sub_active", { status: "active" });
        h.state.db.seed("customers/uid_1/subscriptions/sub_trial", { status: "trialing" });
        h.state.db.seed("customers/uid_1/subscriptions/sub_old", { status: "canceled" });
    });

    const cancelled = [
        { op: "set", path: "customers/uid_1/subscriptions/sub_active", merge: true, data: { status: "canceled", ended_at: NOW_TS } },
        { op: "set", path: "customers/uid_1/subscriptions/sub_trial", merge: true, data: { status: "canceled", ended_at: NOW_TS } },
    ];

    it("onUserDeleted does nothing unless customers are deleted automatically", async () => {
        await kit.onUserDeleted.run({ data: { uid: "uid_1" } } as never);
        expect(stripe().calls).toEqual([]);
        expect(h.state.db.writes).toEqual([]);
    });

    it("onUserDeleted with Auto delete deletes the Stripe customer and marks its live subscriptions canceled", async () => {
        setInstanceEnv({ DELETE_STRIPE_CUSTOMERS: "Auto delete" });
        stripe().when("customers.del", () => ({ id: "cus_1", deleted: true }));
        await kit.onUserDeleted.run({ data: { uid: "uid_1" } } as never);
        await settle();
        expect(stripe().calls).toEqual([{ method: "customers.del", args: ["cus_1"] }]);
        expect(h.state.db.plainWrites()).toEqual(cancelled);
    });

    it("onUserDeleted with no customer document does nothing", async () => {
        setInstanceEnv({ DELETE_STRIPE_CUSTOMERS: "Auto delete" });
        await kit.onUserDeleted.run({ data: { uid: "uid_2" } } as never);
        expect(stripe().calls).toEqual([]);
    });

    it("a Stripe failure is logged and leaves the subscriptions alone", async () => {
        setInstanceEnv({ DELETE_STRIPE_CUSTOMERS: "Auto delete" });
        stripe().when("customers.del", () => {
            throw new Error("No such customer");
        });
        await kit.onUserDeleted.run({ data: { uid: "uid_1" } } as never);
        await settle();
        expect(h.state.db.writes).toEqual([]);
    });

    it("onCustomerDataDeleted with Auto delete deletes the customer named in the deleted document", async () => {
        setInstanceEnv({ DELETE_STRIPE_CUSTOMERS: "Auto delete" });
        stripe().when("customers.del", () => ({ id: "cus_1", deleted: true }));
        const ref = new FakeDocRef(h.state.db, "customers/uid_1");
        const snap = new FakeDocSnapshot(ref, { stripeId: "cus_1" });
        h.state.db.docs.delete("customers/uid_1");
        await kit.onCustomerDataDeleted.run({ data: snap, params: { uid: "uid_1" } } as never);
        await settle();
        expect(stripe().calls).toEqual([{ method: "customers.del", args: ["cus_1"] }]);
        expect(h.state.db.plainWrites()).toEqual(cancelled);
    });

    it("onCustomerDataDeleted does nothing unless customers are deleted automatically", async () => {
        const snap = new FakeDocSnapshot(new FakeDocRef(h.state.db, "customers/uid_1"), { stripeId: "cus_1" });
        await kit.onCustomerDataDeleted.run({ data: snap, params: { uid: "uid_1" } } as never);
        expect(stripe().calls).toEqual([]);
    });
});
