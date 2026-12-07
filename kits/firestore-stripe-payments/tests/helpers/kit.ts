// What a characterization test runs the kit against: the fakes, the
// instance's environment, Stripe-shaped fixtures and helpers to call the
// deployed functions. The vi.mock() calls themselves sit in each test file
// (they must), and read the state built here.
import { FakeAuth } from "./fake-auth";
import { FakeFirestore } from "./fake-firestore";
import type { FakeStripe } from "./fake-stripe";

export interface KitState {
    db: FakeFirestore;
    auth: FakeAuth;
    stripe: FakeStripe | undefined;
    /** Arguments of every `new Stripe(...)` the kit made. */
    stripeConstructed: Array<{ key: string; options: unknown }>;
    published: Array<{ channel: string; options: unknown; event: { type: string; data: unknown } }>;
    logs: string[];
}

export function newState(previous?: KitState): KitState {
    previous?.stripe?.reset();
    return {
        db: new FakeFirestore(),
        auth: new FakeAuth(),
        stripe: previous?.stripe,
        stripeConstructed: previous?.stripeConstructed ?? [],
        published: [],
        logs: [],
    };
}

export const WEBHOOK_SECRET = "whsec_test_kit";

/** The instance's environment, as Fuego's installer writes it. */
export function setInstanceEnv(overrides: Record<string, string | undefined> = {}): void {
    const env: Record<string, string | undefined> = {
        PRODUCTS_COLLECTION: "products",
        CUSTOMERS_COLLECTION: "customers",
        STRIPE_CONFIG_COLLECTION: "configuration",
        SYNC_USERS_ON_CREATE: "Do not sync",
        DELETE_STRIPE_CUSTOMERS: "Do not delete",
        STRIPE_API_KEY: "rk_test_kit",
        STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
        CREATE_CHECKOUT_SESSION_MIN_INSTANCES: "0",
        DATABASE_REGION: "",
        MAX_CLIENT_TRIAL_DAYS: "0",
        EVENTARC_CHANNEL: undefined,
        EXT_SELECTED_EVENTS: undefined,
        ...overrides,
    };
    for (const [k, v] of Object.entries(env)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
}

/** Seconds since the epoch, as Stripe sends them. */
export const T0 = 1_767_225_600; // 2026-01-01T00:00:00Z
/** Timestamp.now() in every test (vi.setSystemTime). */
export const NOW = new Date("2026-12-06T12:00:00Z");
export const NOW_TS = `ts:${NOW.getTime()}`;
export const ts = (seconds: number) => `ts:${seconds * 1000}`;

/** Lets the writes the extension does not await land. */
export const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

// --- Stripe-shaped fixtures (only the fields the kit reads, plus a few) ---

export const product = (over: Record<string, unknown> = {}) => ({
    id: "prod_premium",
    object: "product",
    active: true,
    name: "Premium",
    description: "The premium plan",
    images: ["https://example.com/premium.png"],
    metadata: { firebaseRole: "premium", color: "gold" },
    tax_code: null,
    livemode: false,
    ...over,
});

export const price = (over: Record<string, unknown> = {}) => ({
    id: "price_monthly",
    object: "price",
    active: true,
    billing_scheme: "per_unit",
    tiers_mode: null,
    currency: "eur",
    nickname: "Monthly",
    type: "recurring",
    unit_amount: 1000,
    recurring: { interval: "month", interval_count: 1, trial_period_days: null, usage_type: "licensed", aggregate_usage: null },
    transform_quantity: null,
    tax_behavior: "exclusive",
    metadata: { tier: "gold" },
    product: "prod_premium",
    livemode: false,
    ...over,
});

export const paymentMethod = () => ({
    id: "pm_1",
    object: "payment_method",
    customer: "cus_1",
    billing_details: { name: "Ada Lovelace", phone: "+390000000", address: { city: "Rome", country: "IT", line1: "Via Roma 1", line2: null, postal_code: "00100", state: null }, email: null },
});

export const subscription = (over: Record<string, unknown> = {}, productOver: Record<string, unknown> = {}) => ({
    id: "sub_1",
    object: "subscription",
    customer: "cus_1",
    status: "active",
    livemode: false,
    metadata: { plan: "web" },
    default_payment_method: paymentMethod(),
    items: {
        object: "list",
        data: [{ id: "si_1", object: "subscription_item", quantity: 1, price: price({ product: product(productOver) }) }],
    },
    cancel_at_period_end: false,
    cancel_at: null,
    canceled_at: null,
    current_period_start: T0,
    current_period_end: T0 + 30 * 86400,
    created: T0,
    ended_at: null,
    trial_start: null,
    trial_end: null,
    ...over,
});

export const invoice = (over: Record<string, unknown> = {}) => ({
    id: "in_1",
    object: "invoice",
    customer: "cus_1",
    subscription: "sub_1",
    payment_intent: "pi_1",
    status: "paid",
    amount_paid: 1000,
    lines: { object: "list", data: [{ id: "il_1", object: "line_item", price: { id: "price_monthly", product: "prod_premium" } }] },
    ...over,
});

export const paymentIntent = (over: Record<string, unknown> = {}) => ({
    id: "pi_1",
    object: "payment_intent",
    customer: "cus_1",
    amount: 1000,
    currency: "eur",
    status: "succeeded",
    metadata: {},
    ...over,
});

export const checkoutSession = (over: Record<string, unknown> = {}) => ({
    id: "cs_1",
    object: "checkout.session",
    mode: "subscription",
    customer: "cus_1",
    subscription: "sub_1",
    payment_intent: null,
    tax_id_collection: { enabled: false },
    customer_details: { email: "ada@example.com", name: "Ada Lovelace", tax_exempt: "none", tax_ids: [{ type: "eu_vat", value: "IT123" }] },
    ...over,
});

export const taxRate = (over: Record<string, unknown> = {}) => ({
    id: "txr_1",
    object: "tax_rate",
    active: true,
    display_name: "VAT",
    percentage: 22,
    inclusive: false,
    jurisdiction: "IT",
    metadata: { region: "it" },
    ...over,
});
