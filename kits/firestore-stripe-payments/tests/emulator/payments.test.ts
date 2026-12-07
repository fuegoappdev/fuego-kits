// Opt-in emulator test (KIT_EMULATOR=1, after `npm run build`): the built kit
// runs in the Functions emulator against the Auth and Firestore emulators, and
// its Stripe client talks to stripe-mock (github.com/stripe/stripe-mock)
// instead of Stripe. No Stripe account is needed. It skips itself when the
// firebase CLI, Java or stripe-mock is not on PATH (the CI emulator job has no
// stripe-mock, so there it skips).
//
// What it covers, end to end through the deployed function code:
// - webhook signatures (signed with the Stripe library, as Stripe signs): a
//   bad one answers 401 and writes nothing; product and price events write
//   their documents; an unknown event type and `invoice.upcoming` answer 200;
// - a new Auth user gets a Stripe customer (SYNC_USERS_ON_CREATE=Sync), once,
//   with the uid's idempotency key;
// - a checkout document gets a Checkout session (the document id as the
//   idempotency key); documents that the field checks (src/checkout-fields.ts)
//   refuse get an error and reach no Stripe create: trial_period_days above
//   MAX_CLIENT_TRIAL_DAYS, a trial with payment_method_collection
//   'if_required', price_data, trial_period_days with client 'mobile';
// - the portal callable answers a URL to a signed-in user and refuses others;
// - a subscription event writes the subscription document and the stripeRole
//   claim; deleting the user (DELETE_STRIPE_CUSTOMERS=Auto delete) deletes the
//   Stripe customer and marks the subscription canceled.
//
// What it cannot cover: stripe-mock is stateless and answers canned objects
// from the latest API version, whatever the request asked for. A small
// recording proxy between the kit and stripe-mock (below) records every request
// and edits one answer: the subscription the kit retrieves gets the customer of
// the event (also on its expanded payment method), the 2022-11-15 period
// fields (basil moved them onto the items) and a `firebaseRole` on its product. Real Stripe behaviour (Checkout, trials,
// idempotency, the portal, cancellation) is the test mode run in TESTING.md.
//
// It starts its own stripe-mock, proxy and emulators on their own ports from a
// throwaway project folder under tests/emulator/.work/.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createServer, request as httpRequest, type Server } from "node:http";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const PROJECT = "demo-fuego-stripe-payments";
const PORTS = { auth: 9611, firestore: 8611, functions: 5611, hub: 4611, logging: 4711, stripeMock: 12611, stripeMockHttps: 12612, proxy: 12613 };
const work = fileURLToPath(new URL("./.work/", import.meta.url));
const kitDir = fileURLToPath(new URL("../../", import.meta.url));
const kitLib = fileURLToPath(new URL("../../lib/index.js", import.meta.url));
const OWNER = { Authorization: "Bearer owner", "Content-Type": "application/json" };
const AUTH = `http://127.0.0.1:${PORTS.auth}/identitytoolkit.googleapis.com/v1`;
const DOCS = `http://127.0.0.1:${PORTS.firestore}/v1/projects/${PROJECT}/databases/(default)/documents`;
const FUNCTIONS = `http://127.0.0.1:${PORTS.functions}/${PROJECT}/us-central1`;
// Fake values for the emulator only; stripe-mock accepts any sk_test_ key.
const STRIPE_KEY = "sk_test_emulator";
const WEBHOOK_SECRET = "whsec_emulator";
const ROLE = "premium";

// The kit's own stripe 11.15.0, to sign the webhook fixtures as Stripe does.
const Stripe = createRequire(kitLib)("stripe");
const signer = new Stripe(STRIPE_KEY, { apiVersion: "2022-11-15" });

const missing = [
    ["firebase", ["--version"]],
    ["java", ["-version"]],
    ["stripe-mock", ["-version"]],
].filter(([cmd, args]) => spawnSync(cmd as string, args as string[], { stdio: "ignore" }).status !== 0).map(([cmd]) => cmd);
if (missing.length) console.warn(`firestore-stripe-payments emulator test skipped: not on PATH: ${missing.join(", ")}`);

interface Call {
    method: string;
    path: string;
    body: string;
    idempotencyKey?: string;
}
const calls: Call[] = [];
const callsTo = (method: string, path: string | RegExp) =>
    calls.filter((c) => c.method === method && (typeof path === "string" ? c.path.split("?")[0] === path : path.test(c.path)));

let stripeMock: ChildProcess;
let proxy: Server;
let emulators: ChildProcess;
let output = "";

function waitFor(check: () => boolean | Promise<boolean>, ms: number, what: string): Promise<void> {
    const until = Date.now() + ms;
    return new Promise((resolve, reject) => {
        const tick = async () => {
            if (await check()) return resolve();
            if (Date.now() > until) return reject(new Error(`timed out waiting for ${what}\n${output.slice(-4000)}`));
            setTimeout(tick, 250);
        };
        void tick();
    });
}

/** Forwards to stripe-mock, records the request, edits a retrieved subscription. */
function startProxy(): Promise<Server> {
    const server = createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
            const body = Buffer.concat(chunks).toString();
            calls.push({ method: req.method!, path: req.url!, body, idempotencyKey: req.headers["idempotency-key"] as string | undefined });
            const upstream = httpRequest(
                { host: "127.0.0.1", port: PORTS.stripeMock, method: req.method, path: req.url, headers: { ...req.headers, host: `127.0.0.1:${PORTS.stripeMock}` } },
                (up) => {
                    const parts: Buffer[] = [];
                    up.on("data", (c) => parts.push(c));
                    up.on("end", () => {
                        let text = Buffer.concat(parts).toString();
                        const sub = /^\/v1\/subscriptions\/([^/?]+)/.exec(req.url!);
                        if (req.method === "GET" && sub && up.statusCode === 200) {
                            const s = JSON.parse(text);
                            const item = s.items.data[0];
                            s.id = sub[1];
                            s.customer = subscriptionCustomers.get(sub[1]) ?? s.customer;
                            s.status = "active";
                            s.cancel_at_period_end = false;
                            s.current_period_start = item.current_period_start ?? s.created;
                            s.current_period_end = item.current_period_end ?? s.created + 2_592_000;
                            item.price.product.metadata = { firebaseRole: ROLE };
                            if (s.default_payment_method?.object === "payment_method") s.default_payment_method.customer = s.customer;
                            text = JSON.stringify(s);
                        }
                        const headers = { ...up.headers };
                        delete headers["content-length"];
                        res.writeHead(up.statusCode!, headers);
                        res.end(text);
                    });
                },
            );
            upstream.on("error", (e) => {
                res.writeHead(502);
                res.end(String(e));
            });
            upstream.end(body);
        });
    });
    return new Promise((resolve) => server.listen(PORTS.proxy, "127.0.0.1", () => resolve(server)));
}
const subscriptionCustomers = new Map<string, string>();

async function readDoc(path: string): Promise<Record<string, any> | null> {
    const res = await fetch(`${DOCS}/${path}`, { headers: OWNER });
    return res.status === 404 ? null : ((await res.json()).fields as Record<string, any>);
}

async function writeDoc(path: string, fields: Record<string, unknown>): Promise<void> {
    const res = await fetch(`${DOCS}/${path}`, { method: "PATCH", headers: OWNER, body: JSON.stringify({ fields }) });
    expect(res.ok, await res.text()).toBe(true);
}

/** Signs up a password user; returns its uid and ID token. */
async function signUp(email: string): Promise<{ uid: string; idToken: string }> {
    const res = await fetch(`${AUTH}/accounts:signUp?key=fake`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password: "secret123", returnSecureToken: true }),
    });
    const body = await res.json();
    expect(res.ok, JSON.stringify(body)).toBe(true);
    return { uid: body.localId, idToken: body.idToken };
}

async function claimsOf(uid: string): Promise<Record<string, unknown>> {
    const res = await fetch(`${AUTH}/projects/${PROJECT}/accounts:lookup`, { method: "POST", headers: OWNER, body: JSON.stringify({ localId: [uid] }) });
    const attrs = (await res.json()).users?.[0]?.customAttributes;
    return attrs ? JSON.parse(attrs) : {};
}

async function customerOf(uid: string): Promise<string> {
    await waitFor(async () => (await readDoc(`customers/${uid}`))?.stripeId !== undefined, 60_000, `the customer of ${uid}`);
    return (await readDoc(`customers/${uid}`))!.stripeId.stringValue;
}

let eventCount = 0;
function event(type: string, object: Record<string, unknown>) {
    return {
        id: `evt_emulator_${++eventCount}`,
        object: "event",
        api_version: "2022-11-15",
        created: Math.floor(Date.now() / 1000),
        type,
        data: { object },
        livemode: false,
        pending_webhooks: 1,
        request: { id: null, idempotency_key: null },
    };
}

async function sendWebhook(body: object, secret = WEBHOOK_SECRET): Promise<Response> {
    const payload = JSON.stringify(body);
    const header = signer.webhooks.generateTestHeaderString({ payload, secret });
    return fetch(`${FUNCTIONS}/handleWebhookEvents`, { method: "POST", headers: { "Content-Type": "application/json", "Stripe-Signature": header }, body: payload });
}

/** Writes a checkout document and waits for the function's answer on it. */
async function checkout(uid: string, id: string, fields: Record<string, unknown>): Promise<Record<string, any>> {
    await writeDoc(`customers/${uid}/checkout_sessions/${id}`, fields);
    let doc: Record<string, any> | null = null;
    await waitFor(
        async () => {
            doc = await readDoc(`customers/${uid}/checkout_sessions/${id}`);
            return Boolean(doc?.error || doc?.sessionId || doc?.paymentIntentClientSecret);
        },
        60_000,
        `the checkout document ${id}`,
    );
    return doc!;
}

const str = (stringValue: string) => ({ stringValue });
const int = (n: number) => ({ integerValue: String(n) });
const map = (fields: Record<string, unknown>) => ({ mapValue: { fields } });
const arr = (...values: unknown[]) => ({ arrayValue: { values } });

describe.skipIf(missing.length > 0)("firestore-stripe-payments on the emulators with stripe-mock", () => {
    beforeAll(async () => {
        stripeMock = spawn("stripe-mock", ["-http-port", String(PORTS.stripeMock), "-https-port", String(PORTS.stripeMockHttps)], { stdio: ["ignore", "pipe", "pipe"] });
        stripeMock.stdout!.on("data", (d) => (output += d));
        stripeMock.stderr!.on("data", (d) => (output += d));
        proxy = await startProxy();

        rmSync(work, { recursive: true, force: true });
        mkdirSync(`${work}functions`, { recursive: true });
        writeFileSync(
            `${work}firebase.json`,
            JSON.stringify({
                functions: [{ source: "functions", codebase: "stripe" }],
                emulators: {
                    auth: { port: PORTS.auth },
                    firestore: { port: PORTS.firestore },
                    functions: { port: PORTS.functions },
                    hub: { port: PORTS.hub },
                    logging: { port: PORTS.logging },
                    ui: { enabled: false },
                    singleProjectMode: true,
                },
            }),
        );
        writeFileSync(`${work}functions/package.json`, JSON.stringify({ name: "stripe-payments-emulator-test", private: true, main: "index.js", engines: { node: "22" } }));
        // The kit unchanged; only its Stripe client is pointed at the proxy.
        writeFileSync(
            `${work}functions/index.js`,
            `const stripePath = require.resolve("stripe", { paths: [${JSON.stringify(kitDir)}] });
const Stripe = require(stripePath);
function MockedStripe(key, config) {
    return new Stripe(key, { ...config, host: "127.0.0.1", port: ${PORTS.proxy}, protocol: "http" });
}
Object.setPrototypeOf(MockedStripe, Stripe);
MockedStripe.prototype = Stripe.prototype;
MockedStripe.Stripe = MockedStripe;
MockedStripe.default = MockedStripe;
require.cache[stripePath].exports = MockedStripe;
module.exports = require(${JSON.stringify(kitLib)});
`,
        );
        writeFileSync(
            `${work}functions/.env`,
            [
                "PRODUCTS_COLLECTION=products",
                "CUSTOMERS_COLLECTION=customers",
                "STRIPE_CONFIG_COLLECTION=configuration",
                "SYNC_USERS_ON_CREATE=Sync",
                "DELETE_STRIPE_CUSTOMERS=Auto delete",
                "CREATE_CHECKOUT_SESSION_MIN_INSTANCES=0",
                "DATABASE_REGION=",
                "MAX_CLIENT_TRIAL_DAYS=0",
                "",
            ].join("\n"),
        );
        writeFileSync(`${work}functions/.secret.local`, `STRIPE_API_KEY=${STRIPE_KEY}\nSTRIPE_WEBHOOK_SECRET=${WEBHOOK_SECRET}\n`);

        await waitFor(async () => {
            try {
                return (await fetch(`http://127.0.0.1:${PORTS.stripeMock}/v1/customers`, { headers: { Authorization: `Bearer ${STRIPE_KEY}` } })).ok;
            } catch {
                return false;
            }
        }, 30_000, "stripe-mock");

        emulators = spawn("firebase", ["emulators:start", "--project", PROJECT, "--only", "functions,auth,firestore"], {
            cwd: work,
            env: { ...process.env, FIRESTORE_EMULATOR_HOST: undefined, FIREBASE_AUTH_EMULATOR_HOST: undefined, FIREBASE_EMULATOR_HUB: undefined },
            stdio: ["ignore", "pipe", "pipe"],
        });
        emulators.stdout!.on("data", (d) => (output += d));
        emulators.stderr!.on("data", (d) => (output += d));
        await waitFor(() => output.includes("All emulators ready"), 120_000, "the emulators");
    }, 180_000);

    afterAll(async () => {
        if (emulators && emulators.exitCode === null) {
            emulators.kill("SIGINT");
            await new Promise((r) => emulators.once("exit", r));
        }
        stripeMock?.kill();
        await new Promise((r) => (proxy ? proxy.close(r) : r(undefined)));
        rmSync(work, { recursive: true, force: true });
    }, 60_000);

    describe("webhook", () => {
        const product = { id: "prod_emulator_premium", object: "product", active: true, name: "Premium", description: "The premium plan", images: [], metadata: { firebaseRole: ROLE }, tax_code: null };

        it("answers 401 to a bad signature and writes nothing", async () => {
            const res = await sendWebhook(event("product.created", { ...product, id: "prod_emulator_forged" }), "whsec_wrong");
            expect(res.status).toBe(401);
            expect(await readDoc("products/prod_emulator_forged")).toBeNull();
        }, 60_000);

        it("syncs a product and its price", async () => {
            expect((await sendWebhook(event("product.created", product))).status).toBe(200);
            const doc = (await readDoc(`products/${product.id}`))!;
            expect(doc.name).toEqual(str("Premium"));
            expect(doc.role).toEqual(str(ROLE));
            expect(doc.active).toEqual({ booleanValue: true });

            const price = {
                id: "price_emulator_monthly",
                object: "price",
                active: true,
                product: product.id,
                currency: "usd",
                unit_amount: 1500,
                type: "recurring",
                recurring: { interval: "month", interval_count: 1, trial_period_days: null, usage_type: "licensed" },
                billing_scheme: "per_unit",
                description: null,
                nickname: null,
                tiers: null,
                tiers_mode: null,
                transform_quantity: null,
                tax_behavior: "unspecified",
                metadata: {},
            };
            expect((await sendWebhook(event("price.created", price))).status).toBe(200);
            const priceDoc = (await readDoc(`products/${product.id}/prices/${price.id}`))!;
            expect(priceDoc.unit_amount).toEqual(int(1500));
            expect(priceDoc.interval).toEqual(str("month"));
        }, 60_000);

        it("acknowledges an unknown event type and invoice.upcoming with 200", async () => {
            expect((await sendWebhook(event("customer.discount.created", { id: "di_1", object: "discount" }))).status).toBe(200);
            expect((await sendWebhook(event("invoice.upcoming", { object: "invoice", customer: "cus_nobody" }))).status).toBe(200);
        }, 60_000);
    });

    describe("a user's checkout, portal, subscription and deletion", () => {
        let user: { uid: string; idToken: string };
        let customer: string;

        beforeAll(async () => {
            user = await signUp("ada@example.com");
            customer = await customerOf(user.uid);
        }, 90_000);

        it("creates the Stripe customer once, keyed on the uid", async () => {
            const creates = callsTo("POST", "/v1/customers").filter((c) => c.idempotencyKey === `firebase-customer-${user.uid}`);
            expect(creates).toHaveLength(1);
            expect(new URLSearchParams(creates[0].body).get("metadata[firebaseUID]")).toBe(user.uid);
            expect(new URLSearchParams(creates[0].body).get("email")).toBe("ada@example.com");
            expect(customer).toMatch(/^cus_/);
        });

        it("creates a Checkout session for an active price, keyed on the document id", async () => {
            const doc = await checkout(user.uid, "web-ok", { price: str("price_emulator_monthly"), success_url: str("https://example.com/ok"), cancel_url: str("https://example.com/cancel") });
            expect(doc.error).toBeUndefined();
            expect(doc.sessionId.stringValue).toMatch(/^cs_/);
            expect(doc.url.stringValue).toMatch(/^https:\/\//);
            expect(callsTo("GET", "/v1/prices/price_emulator_monthly").length).toBeGreaterThan(0);
            const creates = callsTo("POST", "/v1/checkout/sessions").filter((c) => c.idempotencyKey === "web-ok");
            expect(creates).toHaveLength(1);
            const params = new URLSearchParams(creates[0].body);
            expect(params.get("customer")).toBe(customer);
            expect(params.get("mode")).toBe("subscription");
            expect(params.get("line_items[0][price]")).toBe("price_emulator_monthly");
            expect(params.get("subscription_data[trial_period_days]")).toBeNull();
        }, 90_000);

        const urls = { success_url: str("https://example.com/ok"), cancel_url: str("https://example.com/cancel") };
        it.each([
            ["trial_period_days above MAX_CLIENT_TRIAL_DAYS", "trial-over-max", { price: str("price_emulator_monthly"), trial_period_days: int(14), ...urls }],
            ["a trial with payment_method_collection 'if_required'", "trial-if-required", { price: str("price_emulator_monthly"), trial_period_days: int(14), payment_method_collection: str("if_required"), ...urls }],
            [
                "price_data",
                "price-data",
                { line_items: arr(map({ quantity: int(1), price_data: map({ currency: str("usd"), unit_amount: int(1500), product: str("prod_emulator_premium"), recurring: map({ interval: str("month") }) }) })), ...urls },
            ],
            ["trial_period_days with client 'mobile'", "mobile-trial", { client: str("mobile"), mode: str("subscription"), price: str("price_emulator_monthly"), trial_period_days: int(14) }],
        ])("refuses a checkout document with %s before any Stripe create", async (_name, id, fields) => {
            const doc = await checkout(user.uid, id, fields);
            expect(doc.error.mapValue.fields.message.stringValue).toBeTruthy();
            expect(doc.sessionId).toBeUndefined();
            expect(calls.filter((c) => c.method === "POST" && c.idempotencyKey === id)).toEqual([]);
        }, 90_000);

        it("answers a portal link to the signed-in user only", async () => {
            const res = await fetch(`${FUNCTIONS}/createPortalLink`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${user.idToken}` },
                body: JSON.stringify({ data: { returnUrl: "https://example.com/account" } }),
            });
            const body = await res.json();
            expect(res.status, JSON.stringify(body)).toBe(200);
            expect(body.result.url).toMatch(/^https:\/\//);
            const create = callsTo("POST", "/v1/billing_portal/sessions").at(-1)!;
            expect(new URLSearchParams(create.body).get("customer")).toBe(customer);
            expect(new URLSearchParams(create.body).get("return_url")).toBe("https://example.com/account");

            const anonymous = await fetch(`${FUNCTIONS}/createPortalLink`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ data: {} }) });
            expect(anonymous.status).toBe(401);
        }, 60_000);

        it("writes the subscription document and the stripeRole claim", async () => {
            const sub = "sub_emulator_1";
            subscriptionCustomers.set(sub, customer);
            const res = await sendWebhook(event("customer.subscription.created", { id: sub, object: "subscription", customer, status: "active" }));
            expect(res.status, output.slice(-3000)).toBe(200);
            const doc = (await readDoc(`customers/${user.uid}/subscriptions/${sub}`))!;
            expect(doc.status).toEqual(str("active"));
            expect(doc.role).toEqual(str(ROLE));
            expect(await claimsOf(user.uid)).toEqual({ stripeRole: ROLE });
            // A new subscription copies its payment method's billing details to the customer.
            expect(callsTo("POST", `/v1/customers/${customer}`)).toHaveLength(1);
        }, 60_000);

        it("deletes the Stripe customer and cancels the subscription when the user is deleted", async () => {
            const del = await fetch(`${AUTH}/projects/${PROJECT}/accounts:delete`, { method: "POST", headers: OWNER, body: JSON.stringify({ localId: user.uid }) });
            expect(del.ok).toBe(true);
            await waitFor(async () => (await readDoc(`customers/${user.uid}/subscriptions/sub_emulator_1`))?.status?.stringValue === "canceled", 60_000, "the canceled subscription");
            expect(callsTo("DELETE", `/v1/customers/${customer}`)).toHaveLength(1);
        }, 90_000);
    });
});
