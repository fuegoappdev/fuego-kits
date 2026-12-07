// Characterization of the deployed handleWebhookEvents, through the exported
// 2nd gen function: for each Stripe event type the handler knows, the exact
// Firestore writes, custom claims, Stripe calls and answer. Signatures are
// made and checked by the real Stripe library (stripe 11.15.0); no request
// leaves the process.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeRequest, fakeResponse } from "./helpers/http";
import {
    checkoutSession,
    invoice,
    newState,
    NOW,
    NOW_TS,
    paymentIntent,
    price,
    product,
    setInstanceEnv,
    settle,
    subscription,
    T0,
    taxRate,
    ts,
    WEBHOOK_SECRET,
    type KitState,
} from "./helpers/kit";

const h = vi.hoisted(() => ({ state: undefined as unknown as KitState }));

vi.mock("../src/admin", () => ({
    app: () => ({ name: "[DEFAULT]" }),
    firestore: () => h.state.db,
    auth: () => h.state.auth,
}));
vi.mock("firebase-admin/eventarc", () => ({
    getEventarc: () => ({
        channel: (channel: string, options: unknown) => ({
            publish: async (event: { type: string; data: unknown }) => void h.state.published.push({ channel, options, event }),
        }),
    }),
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

const stripe = () => h.state.stripe!;

function signedRequest(type: string, object: unknown, secret = WEBHOOK_SECRET) {
    const payload = JSON.stringify({ id: "evt_1", object: "event", api_version: "2022-11-15", created: T0, livemode: false, type, data: { object } });
    const signature = stripe().client.webhooks.generateTestHeaderString({ payload, secret });
    return fakeRequest(payload, { "stripe-signature": signature, "content-type": "application/json" });
}

async function deliver(type: string, object: unknown, secret?: string) {
    const res = fakeResponse();
    await kit.handleWebhookEvents(signedRequest(type, object, secret) as never, res as never);
    await settle();
    return res;
}

const received = { received: true };

beforeAll(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
});
afterAll(() => vi.useRealTimers());

beforeEach(() => {
    h.state = newState(h.state);
    setInstanceEnv();
});

/** A customer mapped to Stripe customer cus_1, with an Auth user holding another claim. */
function seedCustomer() {
    h.state.db.seed("customers/uid_1", { email: "ada@example.com", stripeId: "cus_1", stripeLink: "https://dashboard.stripe.com/test/customers/cus_1" });
    h.state.auth.add({ uid: "uid_1", email: "ada@example.com", customClaims: { admin: true } });
}

/** The subscription document the handler writes for subscription(). */
function subscriptionDoc(over: Record<string, unknown> = {}) {
    const sub = subscription();
    return {
        metadata: { plan: "web" },
        role: "premium",
        status: "active",
        stripeLink: "https://dashboard.stripe.com/test/subscriptions/sub_1",
        product: "ref:products/prod_premium",
        price: "ref:products/prod_premium/prices/price_monthly",
        prices: ["ref:products/prod_premium/prices/price_monthly"],
        quantity: 1,
        items: JSON.parse(JSON.stringify(sub.items.data)),
        cancel_at_period_end: false,
        cancel_at: null,
        canceled_at: null,
        current_period_start: ts(T0),
        current_period_end: ts(T0 + 30 * 86400),
        created: ts(T0),
        ended_at: null,
        trial_start: null,
        trial_end: null,
        ...over,
    };
}

const subscriptionRetrieve = { method: "subscriptions.retrieve", args: ["sub_1", { expand: ["default_payment_method", "items.data.price.product"] }] };
const billingCopy = {
    method: "customers.update",
    args: ["cus_1", { name: "Ada Lovelace", phone: "+390000000", address: { city: "Rome", country: "IT", line1: "Via Roma 1", line2: null, postal_code: "00100", state: null } }],
};

describe("signature", () => {
    it("a bad signature answers 401 and changes nothing", async () => {
        seedCustomer();
        const res = await deliver("product.created", product(), "whsec_other");
        expect(res.statusCode).toBe(401);
        expect(res._getData()).toBe("Webhook Error: Invalid Secret");
        expect(h.state.db.writes).toEqual([]);
        expect(stripe().calls).toEqual([]);
        expect(h.state.auth.claimWrites).toEqual([]);
    });

    it("a missing signature answers 401 and changes nothing", async () => {
        const res = fakeResponse();
        const req = signedRequest("product.created", product());
        delete (req.headers as Record<string, string>)["stripe-signature"];
        await kit.handleWebhookEvents(req as never, res as never);
        expect(res.statusCode).toBe(401);
        expect(h.state.db.writes).toEqual([]);
    });

    it("a body changed after signing answers 401", async () => {
        const req = signedRequest("product.created", product());
        req.rawBody = Buffer.from(req.rawBody.toString().replace("Premium", "Free"));
        const res = fakeResponse();
        await kit.handleWebhookEvents(req as never, res as never);
        expect(res.statusCode).toBe(401);
        expect(h.state.db.writes).toEqual([]);
    });
});

describe("event types the handler does not know", () => {
    it.each(["customer.created", "charge.succeeded", "invoice.created", "payout.paid"])("%s is acknowledged and ignored", async (type) => {
        const res = await deliver(type, { id: "x_1", object: type.split(".")[0] });
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res._getData())).toEqual(received);
        expect(h.state.db.writes).toEqual([]);
        expect(stripe().calls).toEqual([]);
    });
});

describe("products and prices", () => {
    it.each(["product.created", "product.updated"])("%s merges the product document", async (type) => {
        const res = await deliver(type, product());
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res._getData())).toEqual(received);
        expect(h.state.db.plainWrites()).toEqual([
            {
                op: "set",
                path: "products/prod_premium",
                merge: true,
                data: {
                    active: true,
                    name: "Premium",
                    description: "The premium plan",
                    role: "premium",
                    images: ["https://example.com/premium.png"],
                    metadata: { firebaseRole: "premium", color: "gold" },
                    tax_code: null,
                    stripe_metadata_color: "gold",
                },
            },
        ]);
    });

    it("a product without firebaseRole has role null", async () => {
        await deliver("product.created", product({ metadata: {} }));
        expect(h.state.db.plainWrites()[0]!.data).toMatchObject({ role: null, metadata: {} });
    });

    it.each(["price.created", "price.updated"])("%s merges the price document", async (type) => {
        await deliver(type, price());
        expect(h.state.db.plainWrites()).toEqual([
            {
                op: "set",
                path: "products/prod_premium/prices/price_monthly",
                merge: true,
                data: {
                    active: true,
                    billing_scheme: "per_unit",
                    tiers_mode: null,
                    tiers: null,
                    currency: "eur",
                    description: "Monthly",
                    type: "recurring",
                    unit_amount: 1000,
                    recurring: { interval: "month", interval_count: 1, trial_period_days: null, usage_type: "licensed", aggregate_usage: null },
                    interval: "month",
                    interval_count: 1,
                    trial_period_days: null,
                    transform_quantity: null,
                    tax_behavior: "exclusive",
                    metadata: { tier: "gold" },
                    product: "prod_premium",
                    stripe_metadata_tier: "gold",
                },
            },
        ]);
        expect(stripe().calls).toEqual([]);
    });

    it("a tiered price is read again with its tiers", async () => {
        const tiers = [{ up_to: 10, unit_amount: 500, flat_amount: null }, { up_to: null, unit_amount: 400, flat_amount: null }];
        stripe().when("prices.retrieve", () => price({ billing_scheme: "tiered", tiers_mode: "graduated", tiers, unit_amount: null }));
        await deliver("price.updated", price({ billing_scheme: "tiered", tiers_mode: "graduated", unit_amount: null }));
        expect(stripe().calls).toEqual([{ method: "prices.retrieve", args: ["price_monthly", { expand: ["tiers"] }] }]);
        expect(h.state.db.plainWrites()[0]!.data).toMatchObject({ billing_scheme: "tiered", tiers_mode: "graduated", tiers, unit_amount: null });
    });

    it("product.deleted deletes the product document", async () => {
        h.state.db.seed("products/prod_premium", { name: "Premium" });
        await deliver("product.deleted", product());
        expect(h.state.db.plainWrites()).toEqual([{ op: "delete", path: "products/prod_premium" }]);
    });

    it("price.deleted deletes the price document", async () => {
        await deliver("price.deleted", price());
        expect(h.state.db.plainWrites()).toEqual([{ op: "delete", path: "products/prod_premium/prices/price_monthly" }]);
    });
});

describe("tax rates", () => {
    it.each(["tax_rate.created", "tax_rate.updated"])("%s replaces the tax rate document, metadata prefixed", async (type) => {
        await deliver(type, taxRate());
        expect(h.state.db.plainWrites()).toEqual([
            {
                op: "set",
                path: "products/tax_rates/tax_rates/txr_1",
                data: { id: "txr_1", object: "tax_rate", active: true, display_name: "VAT", percentage: 22, inclusive: false, jurisdiction: "IT", stripe_metadata_region: "it" },
            },
        ]);
    });
});

describe("subscriptions", () => {
    beforeEach(seedCustomer);

    it("customer.subscription.created replaces the subscription, sets the role and copies the billing details", async () => {
        stripe().when("subscriptions.retrieve", () => subscription());
        stripe().when("customers.update", () => ({ id: "cus_1" }));
        const res = await deliver("customer.subscription.created", subscription());
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res._getData())).toEqual(received);
        expect(stripe().calls).toEqual([subscriptionRetrieve, billingCopy]);
        expect(h.state.db.plainWrites()).toEqual([{ op: "set", path: "customers/uid_1/subscriptions/sub_1", data: subscriptionDoc() }]);
        expect(h.state.auth.claimWrites).toEqual([{ uid: "uid_1", claims: { admin: true, stripeRole: "premium" } }]);
    });

    it.each(["customer.subscription.updated", "customer.subscription.deleted"])("%s re-reads the subscription and does not copy billing details", async (type) => {
        stripe().when("subscriptions.retrieve", () => subscription());
        await deliver(type, subscription({ status: "incomplete" }));
        expect(stripe().calls).toEqual([subscriptionRetrieve]);
        expect(h.state.db.plainWrites()).toEqual([{ op: "set", path: "customers/uid_1/subscriptions/sub_1", data: subscriptionDoc() }]);
        expect(h.state.auth.claimWrites).toEqual([{ uid: "uid_1", claims: { admin: true, stripeRole: "premium" } }]);
    });

    it.each(["trialing", "active"])("status %s sets stripeRole", async (status) => {
        stripe().when("subscriptions.retrieve", () => subscription({ status }));
        await deliver("customer.subscription.updated", subscription());
        expect(h.state.auth.claimWrites).toEqual([{ uid: "uid_1", claims: { admin: true, stripeRole: "premium" } }]);
    });

    it.each(["past_due", "canceled", "incomplete", "incomplete_expired", "unpaid"])("status %s sets stripeRole to null", async (status) => {
        stripe().when("subscriptions.retrieve", () => subscription({ status }));
        await deliver("customer.subscription.updated", subscription());
        expect(h.state.db.plainWrites()[0]!.data).toMatchObject({ status, role: "premium" });
        expect(h.state.auth.claimWrites).toEqual([{ uid: "uid_1", claims: { admin: true, stripeRole: null } }]);
    });

    it("a product without firebaseRole writes role null and leaves the claims alone", async () => {
        stripe().when("subscriptions.retrieve", () => subscription({}, { metadata: {} }));
        stripe().when("customers.update", () => ({}));
        await deliver("customer.subscription.created", subscription());
        expect(h.state.db.plainWrites()[0]!.data).toMatchObject({ role: null });
        expect(h.state.auth.claimWrites).toEqual([]);
        expect(stripe().calls.map((c) => c.method)).toEqual(["subscriptions.retrieve", "customers.update"]);
    });

    it("trial, cancellation and end dates become timestamps", async () => {
        stripe().when("subscriptions.retrieve", () =>
            subscription({ status: "trialing", trial_start: T0, trial_end: T0 + 7 * 86400, cancel_at: T0 + 60 * 86400, canceled_at: T0 + 86400, ended_at: T0 + 2 * 86400 }),
        );
        await deliver("customer.subscription.updated", subscription());
        expect(h.state.db.plainWrites()[0]!.data).toMatchObject({
            trial_start: ts(T0),
            trial_end: ts(T0 + 7 * 86400),
            cancel_at: ts(T0 + 60 * 86400),
            canceled_at: ts(T0 + 86400),
            ended_at: ts(T0 + 2 * 86400),
        });
    });

    it("a user missing from Auth: the subscription is written, the claims and the billing copy are skipped", async () => {
        h.state.auth.users.clear();
        stripe().when("subscriptions.retrieve", () => subscription());
        const res = await deliver("customer.subscription.created", subscription());
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res._getData())).toEqual(received);
        expect(h.state.db.plainWrites()).toHaveLength(1);
        expect(stripe().calls).toEqual([subscriptionRetrieve]);
    });
});

describe("checkout sessions", () => {
    beforeEach(seedCustomer);

    it.each(["checkout.session.completed", "checkout.session.async_payment_succeeded", "checkout.session.async_payment_failed"])(
        "%s in subscription mode handles the subscription as created",
        async (type) => {
            stripe().when("subscriptions.retrieve", () => subscription());
            stripe().when("customers.update", () => ({}));
            const res = await deliver(type, checkoutSession());
            expect(res.statusCode).toBe(200);
            expect(stripe().calls).toEqual([subscriptionRetrieve, billingCopy]);
            expect(h.state.db.plainWrites()).toEqual([{ op: "set", path: "customers/uid_1/subscriptions/sub_1", data: subscriptionDoc() }]);
            expect(h.state.auth.claimWrites).toHaveLength(1);
        },
    );

    it.each(["checkout.session.completed", "checkout.session.async_payment_succeeded", "checkout.session.async_payment_failed"])(
        "%s in payment mode merges the payment with its prices and line items",
        async (type) => {
            const items = [{ id: "li_1", object: "item", quantity: 2, price: { id: "price_once", product: "prod_ebook" } }];
            stripe().when("paymentIntents.retrieve", () => paymentIntent());
            stripe().when("checkout.sessions.listLineItems", () => ({ object: "list", data: items, has_more: false }));
            await deliver(type, checkoutSession({ mode: "payment", subscription: null, payment_intent: "pi_1" }));
            expect(stripe().calls).toEqual([
                { method: "paymentIntents.retrieve", args: ["pi_1"] },
                { method: "checkout.sessions.listLineItems", args: ["cs_1"] },
            ]);
            expect(h.state.db.plainWrites()).toEqual([
                {
                    op: "set",
                    path: "customers/uid_1/payments/pi_1",
                    merge: true,
                    data: { ...paymentIntent(), prices: ["ref:products/prod_ebook/prices/price_once"], items },
                },
            ]);
            expect(h.state.auth.claimWrites).toEqual([]);
        },
    );

    it("with tax ID collection, the customer details are merged into the customer document", async () => {
        stripe().when("subscriptions.retrieve", () => subscription());
        stripe().when("customers.update", () => ({}));
        await deliver("checkout.session.completed", checkoutSession({ tax_id_collection: { enabled: true } }));
        expect(h.state.db.plainWrites().at(-1)).toEqual({ op: "set", path: "customers/uid_1", merge: true, data: checkoutSession().customer_details });
        expect(h.state.db.dump()["customers/uid_1"]).toMatchObject({ stripeId: "cus_1", name: "Ada Lovelace", tax_exempt: "none" });
    });
});

describe("invoices", () => {
    beforeEach(seedCustomer);

    it.each(["invoice.paid", "invoice.payment_succeeded", "invoice.payment_failed", "invoice.marked_uncollectible", "invoice.payment_action_required"])(
        "%s replaces the invoice under its subscription and merges its prices into the payment",
        async (type) => {
            await deliver(type, invoice());
            expect(h.state.db.plainWrites()).toEqual([
                { op: "set", path: "customers/uid_1/subscriptions/sub_1/invoices/in_1", data: invoice() },
                { op: "set", path: "customers/uid_1/payments/pi_1", merge: true, data: { prices: ["ref:products/prod_premium/prices/price_monthly"] } },
            ]);
            expect(stripe().calls).toEqual([]);
        },
    );

    it("an invoice without a payment intent keys the payment by the invoice id", async () => {
        await deliver("invoice.paid", invoice({ payment_intent: null }));
        expect(h.state.db.plainWrites()[1]!.path).toBe("customers/uid_1/payments/in_1");
    });
});

describe("payment intents", () => {
    beforeEach(seedCustomer);

    it.each(["payment_intent.processing", "payment_intent.succeeded", "payment_intent.canceled", "payment_intent.payment_failed"])(
        "%s merges the payment intent",
        async (type) => {
            await deliver(type, paymentIntent({ status: type.split(".")[1] }));
            expect(h.state.db.plainWrites()).toEqual([
                { op: "set", path: "customers/uid_1/payments/pi_1", merge: true, data: paymentIntent({ status: type.split(".")[1] }) },
            ]);
        },
    );
});

describe("custom events", () => {
    it("with EVENTARC_CHANNEL set, each handled event is published as com.stripe.v1.<type>", async () => {
        setInstanceEnv({ EVENTARC_CHANNEL: "projects/p/locations/us-central1/channels/firebase", EXT_SELECTED_EVENTS: "com.stripe.v1.product.created" });
        await deliver("product.created", product());
        expect(h.state.published).toEqual([
            {
                channel: "projects/p/locations/us-central1/channels/firebase",
                options: { allowedEventTypes: "com.stripe.v1.product.created" },
                event: { type: "com.stripe.v1.product.created", data: product() },
            },
        ]);
    });

    it("without it, nothing is published", async () => {
        await deliver("product.created", product());
        expect(h.state.published).toEqual([]);
    });

    it("an unknown event type is not published", async () => {
        setInstanceEnv({ EVENTARC_CHANNEL: "projects/p/locations/us-central1/channels/firebase" });
        await deliver("customer.created", { id: "cus_1", object: "customer" });
        expect(h.state.published).toEqual([]);
    });
});

describe("processing errors", () => {
    // The extension answered 200 here, so Stripe never sent a failed event again.
    const failed = { error: "Webhook handler failed. View function logs in Firebase." };

    it("a customer lookup that finds two customer documents answers 500", async () => {
        seedCustomer();
        h.state.db.seed("customers/uid_2", { stripeId: "cus_1" });
        const res = await deliver("payment_intent.succeeded", paymentIntent());
        expect(res.statusCode).toBe(500);
        expect(JSON.parse(res._getData())).toEqual(failed);
        expect(h.state.db.writes).toEqual([]);
        expect(h.state.logs.some((l) => l.includes("User not found!"))).toBe(true);
    });

    it("a payment with no Stripe customer answers 500", async () => {
        seedCustomer();
        const res = await deliver("payment_intent.succeeded", paymentIntent({ customer: null }));
        expect(res.statusCode).toBe(500);
        expect(JSON.parse(res._getData())).toEqual(failed);
        expect(h.state.db.writes).toEqual([]);
    });

    it("a Firestore failure answers 500, so Stripe sends it again", async () => {
        h.state.db.failWith = new Error("unavailable");
        const res = await deliver("product.created", product());
        expect(res.statusCode).toBe(500);
        expect(JSON.parse(res._getData())).toEqual(failed);
    });

    it("a Stripe failure answers 500, so Stripe sends it again", async () => {
        seedCustomer();
        stripe().when("subscriptions.retrieve", () => {
            throw new Error("rate limited");
        });
        const res = await deliver("customer.subscription.updated", subscription());
        expect(res.statusCode).toBe(500);
        expect(JSON.parse(res._getData())).toEqual(failed);
    });

    it("an error is not published as a custom event", async () => {
        setInstanceEnv({ EVENTARC_CHANNEL: "projects/p/locations/us-central1/channels/firebase" });
        h.state.db.failWith = new Error("unavailable");
        await deliver("product.created", product());
        expect(h.state.published).toEqual([]);
    });
});

describe("events acknowledged without changes", () => {
    // Fix 1 answered 500 to these, which Stripe would retry for days although
    // a retry could never succeed; they answer 200 and write nothing.
    const acknowledged = (reason: string) => (l: string) => l.includes("acknowledged without changes") && l.includes(reason);

    /** Exactly one acknowledgement line, naming the event and nothing personal. */
    function expectOneAcknowledgement(type: string, reason: string) {
        const lines = h.state.logs.filter(acknowledged(reason));
        expect(lines).toEqual([expect.stringContaining(`[evt_1] of type [${type}]`)]);
        const all = h.state.logs.join("\n");
        expect(all).not.toMatch(/cus_/);
        expect(all).not.toContain("ada@example.com");
        expect(all).not.toContain("Ada Lovelace");
        expect(h.state.logs.some((l) => l.includes("failed"))).toBe(false);
    }

    it("invoice.upcoming, which has no id to store it under", async () => {
        seedCustomer();
        setInstanceEnv({ EVENTARC_CHANNEL: "projects/p/locations/us-central1/channels/firebase" });
        const res = await deliver("invoice.upcoming", invoice({ id: undefined }));
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res._getData())).toEqual(received);
        expect(h.state.db.writes).toEqual([]);
        expect(stripe().calls).toEqual([]);
        expect(h.state.published).toEqual([]);
        expectOneAcknowledgement("invoice.upcoming", "an upcoming invoice has no id");
    });

    it.each([
        ["payment_intent.succeeded", () => paymentIntent({ customer: "cus_unknown" })],
        ["customer.subscription.updated", () => subscription({ customer: "cus_unknown" })],
        ["invoice.paid", () => invoice({ customer: "cus_unknown" })],
        ["checkout.session.completed", () => checkoutSession({ customer: "cus_unknown" })],
    ])("%s for a Stripe customer that no customer document names", async (type, object) => {
        seedCustomer();
        setInstanceEnv({ EVENTARC_CHANNEL: "projects/p/locations/us-central1/channels/firebase" });
        const res = await deliver(type, object());
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res._getData())).toEqual(received);
        expect(h.state.db.writes).toEqual([]);
        expect(h.state.auth.claimWrites).toEqual([]);
        expect(stripe().calls).toEqual([]);
        expect(h.state.published).toEqual([]);
        expectOneAcknowledgement(type, "no customer document names its Stripe customer");
    });
});

describe("what is logged", () => {
    it("never the webhook secret, the API key or an event body", async () => {
        seedCustomer();
        stripe().when("subscriptions.retrieve", () => subscription());
        stripe().when("customers.update", () => ({}));
        await deliver("customer.subscription.created", subscription());
        await deliver("product.created", product(), "whsec_other");
        const all = h.state.logs.join("\n");
        expect(all).not.toContain(WEBHOOK_SECRET);
        expect(all).not.toContain("rk_test_kit");
        expect(all).not.toContain("Ada Lovelace");
        expect(all).not.toContain("ada@example.com");
    });
});
