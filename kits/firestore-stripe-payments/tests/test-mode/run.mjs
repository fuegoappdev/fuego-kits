// The release run in Stripe TEST mode (TESTING.md, "Release run"). Not a vitest
// file: it needs a Stripe test-mode key and, for the checkout, a person (or a
// browser) to pay on Stripe's hosted page with a test card.
//
//   npm run build -w kits/firestore-stripe-payments
//   STRIPE_TEST_ENV_FILE=~/.config/fuego-kits/stripe-test.env \
//     node kits/firestore-stripe-payments/tests/test-mode/run.mjs --delete=off
//   … then again with --delete=on
//
// The key comes from STRIPE_TEST_SECRET_KEY, or from the KEY=VALUE file named
// by STRIPE_TEST_ENV_FILE (keep it outside the repository). Only sk_test_ and
// rk_test_ keys are accepted. The key and the webhook secret go only into the
// throwaway project folder (tests/test-mode/.work/, gitignored, mode 600,
// deleted when the run ends) and are masked in its logs.
//
// It runs the built kit (lib/) on the Auth, Firestore and Functions emulators
// with the security rules the extension documents, and forwards the test
// account's events to the emulated webhook with `stripe listen`. Each step
// prints PASS or FAIL; the exit code is the number of failures.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, "").split("=")));
if (!["on", "off"].includes(args.delete)) {
    console.error("usage: node run.mjs --delete=on|off [--pay-minutes=15]");
    process.exit(2);
}
const payMinutes = Number(args["pay-minutes"] ?? 15);
const kitDir = fileURLToPath(new URL("../../", import.meta.url));
const kitLib = `${kitDir}lib/index.js`;
const work = fileURLToPath(new URL("./.work/", import.meta.url));
const PROJECT = "demo-fuego-stripe-test-mode";
const PORTS = { auth: 9721, firestore: 8721, functions: 5721, hub: 4821, logging: 4921 };
const FUNCTIONS = `http://127.0.0.1:${PORTS.functions}/${PROJECT}/us-central1`;
const AUTH = `http://127.0.0.1:${PORTS.auth}/identitytoolkit.googleapis.com/v1`;
const DOCS = `http://127.0.0.1:${PORTS.firestore}/v1/projects/${PROJECT}/databases/(default)/documents`;
const OWNER = { Authorization: "Bearer owner", "Content-Type": "application/json" };
const ROLE = "premium";
const MARK = "firestore-stripe-payments"; // metadata.fuego_kit_test on what the run creates in Stripe

// --- the key --------------------------------------------------------------
let key = process.env.STRIPE_TEST_SECRET_KEY;
if (!key && process.env.STRIPE_TEST_ENV_FILE) {
    for (const line of readFileSync(process.env.STRIPE_TEST_ENV_FILE.replace(/^~/, process.env.HOME), "utf8").split("\n")) {
        const m = /^\s*(?:export\s+)?STRIPE_TEST_SECRET_KEY\s*=\s*["']?([^"'\s]+)/.exec(line);
        if (m) key = m[1];
    }
}
if (!key) fail0("no STRIPE_TEST_SECRET_KEY (environment or STRIPE_TEST_ENV_FILE)");
if (/^(sk|rk)_live_/.test(key)) fail0("refused: a live-mode key");
if (!/^(sk|rk)_test_/.test(key)) fail0("refused: not a test-mode key (sk_test_ or rk_test_)");
function fail0(message) {
    console.error(message);
    process.exit(2);
}
const Stripe = createRequire(kitLib)("stripe");
const stripe = new Stripe(key, { apiVersion: "2022-11-15" });
const printed = spawnSync("stripe", ["listen", "--print-secret", "--api-key", key], { encoding: "utf8" });
const whsec = printed.stdout?.trim() ?? "";
if (!/^whsec_/.test(whsec)) fail0(`stripe listen --print-secret failed (is the Stripe CLI installed?): ${(printed.stderr ?? "").split(key).join("<key>")}`);
const mask = (text) => String(text).split(key).join("<key>").split(whsec).join("<whsec>");

// --- the throwaway project --------------------------------------------------
rmSync(work, { recursive: true, force: true });
mkdirSync(`${work}functions`, { recursive: true });
// The rules of the extension's POSTINSTALL.md, collections at their defaults.
writeFileSync(
    `${work}firestore.rules`,
    `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /customers/{uid} {
      allow read: if request.auth.uid == uid;
      match /checkout_sessions/{id} {
        allow read, write: if request.auth.uid == uid;
      }
      match /subscriptions/{id} {
        allow read: if request.auth.uid == uid;
      }
      match /payments/{id} {
        allow read: if request.auth.uid == uid;
      }
    }
    match /products/{id} {
      allow read: if true;
      match /prices/{id} {
        allow read: if true;
      }
      match /tax_rates/{id} {
        allow read: if true;
      }
    }
  }
}
`,
);
writeFileSync(
    `${work}firebase.json`,
    JSON.stringify({
        functions: [{ source: "functions", codebase: "stripe" }],
        firestore: { rules: "firestore.rules" },
        emulators: { ...Object.fromEntries(["auth", "firestore", "functions", "hub", "logging"].map((e) => [e, { port: PORTS[e] }])), ui: { enabled: false }, singleProjectMode: true },
    }),
);
writeFileSync(`${work}functions/package.json`, JSON.stringify({ name: "stripe-payments-test-mode", private: true, main: "index.js", engines: { node: "22" } }));
writeFileSync(`${work}functions/index.js`, `module.exports = require(${JSON.stringify(kitLib)});\n`);
writeFileSync(
    `${work}functions/.env`,
    [
        "PRODUCTS_COLLECTION=products",
        "CUSTOMERS_COLLECTION=customers",
        "STRIPE_CONFIG_COLLECTION=configuration",
        "SYNC_USERS_ON_CREATE=Do not sync",
        `DELETE_STRIPE_CUSTOMERS=${args.delete === "on" ? "Auto delete" : "Do not delete"}`,
        "CREATE_CHECKOUT_SESSION_MIN_INSTANCES=0",
        "DATABASE_REGION=",
        "MAX_CLIENT_TRIAL_DAYS=0",
        "",
    ].join("\n"),
);
writeFileSync(`${work}functions/.secret.local`, `STRIPE_API_KEY=${key}\nSTRIPE_WEBHOOK_SECRET=${whsec}\n`);
chmodSync(`${work}functions/.secret.local`, 0o600);

// --- helpers ----------------------------------------------------------------
const children = [];
function start(cmd, argv, logFile, ready) {
    const child = spawn(cmd, argv, { cwd: work, env: { ...process.env, FIRESTORE_EMULATOR_HOST: undefined, FIREBASE_AUTH_EMULATOR_HOST: undefined }, stdio: ["ignore", "pipe", "pipe"] });
    children.push(child);
    let out = "";
    const onData = (d) => {
        const text = mask(d);
        out += text;
        appendFileSync(`${work}${logFile}`, text);
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    return waitFor(() => out.includes(ready), 180_000, `${cmd}; see tests/test-mode/.work/${logFile}`);
}
function stopAll() {
    for (const c of children) if (c.exitCode === null) c.kill("SIGINT");
    // The key never stays on disk after the run; the masked logs do.
    rmSync(`${work}functions/.secret.local`, { force: true });
}
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(130));
process.on("exit", stopAll);

function waitFor(check, ms, what) {
    const until = Date.now() + ms;
    return new Promise((resolve, reject) => {
        const tick = async () => {
            try {
                const value = await check();
                if (value) return resolve(value);
            } catch {}
            if (Date.now() > until) return reject(new Error(`timed out waiting for ${what}`));
            setTimeout(tick, 1000);
        };
        void tick();
    });
}

const toValue = (v) =>
    v === null ? { nullValue: null }
    : typeof v === "string" ? { stringValue: v }
    : typeof v === "boolean" ? { booleanValue: v }
    : typeof v === "number" ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v })
    : Array.isArray(v) ? { arrayValue: { values: v.map(toValue) } }
    : { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toValue(x)])) } };
const fromValue = (v) =>
    "stringValue" in v ? v.stringValue
    : "integerValue" in v ? Number(v.integerValue)
    : "booleanValue" in v ? v.booleanValue
    : "doubleValue" in v ? v.doubleValue
    : "nullValue" in v ? null
    : "timestampValue" in v ? v.timestampValue
    : "referenceValue" in v ? v.referenceValue.replace(/^.*\/documents\//, "")
    : "arrayValue" in v ? (v.arrayValue.values ?? []).map(fromValue)
    : "mapValue" in v ? Object.fromEntries(Object.entries(v.mapValue.fields ?? {}).map(([k, x]) => [k, fromValue(x)]))
    : v;
async function readDoc(path) {
    const res = await fetch(`${DOCS}/${path}`, { headers: OWNER });
    return res.status === 404 ? null : fromValue({ mapValue: { fields: (await res.json()).fields ?? {} } });
}
async function listDocs(path) {
    const res = await fetch(`${DOCS}/${path}`, { headers: OWNER });
    return ((await res.json()).documents ?? []).map((d) => ({ id: d.name.split("/").pop(), ...fromValue({ mapValue: { fields: d.fields ?? {} } }) }));
}
/** Creates a document as the signed-in user, so the security rules apply. */
async function clientCreate(idToken, collection, id, data) {
    const res = await fetch(`${DOCS}/${collection}?documentId=${id}`, { method: "POST", headers: { Authorization: `Bearer ${idToken}`, "Content-Type": "application/json" }, body: JSON.stringify({ fields: toValue(data).mapValue.fields }) });
    if (!res.ok) throw new Error(`client create of ${collection}/${id}: ${res.status} ${(await res.json()).error?.message}`);
}
async function claimsOf(uid) {
    const res = await fetch(`${AUTH}/projects/${PROJECT}/accounts:lookup`, { method: "POST", headers: OWNER, body: JSON.stringify({ localId: [uid] }) });
    const attrs = (await res.json()).users?.[0]?.customAttributes;
    return attrs ? JSON.parse(attrs) : {};
}
async function checkout(idToken, uid, id, data) {
    await clientCreate(idToken, `customers/${uid}/checkout_sessions`, id, data);
    return waitFor(async () => {
        const d = await readDoc(`customers/${uid}/checkout_sessions/${id}`);
        return d && (d.error || d.sessionId) ? d : null;
    }, 60_000, `the checkout document ${id}`);
}

const results = [];
async function step(name, body) {
    try {
        const detail = await body();
        results.push([name, "PASS"]);
        console.log(`PASS  ${name}${detail ? `: ${detail}` : ""}`);
    } catch (error) {
        results.push([name, "FAIL"]);
        console.log(`FAIL  ${name}: ${mask(error.message)}`);
    }
}
function check(condition, message) {
    if (!condition) throw new Error(message);
}

// --- the run ----------------------------------------------------------------
console.log(`Release run in Stripe test mode, DELETE_STRIPE_CUSTOMERS=${args.delete === "on" ? "Auto delete" : "Do not delete"}`);
const events = [
    "product.created", "product.updated", "product.deleted", "price.created", "price.updated", "price.deleted",
    "checkout.session.completed", "customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted",
    "invoice.paid", "invoice.payment_succeeded", "invoice.payment_failed", "invoice.upcoming",
    "payment_intent.processing", "payment_intent.succeeded", "payment_intent.canceled", "payment_intent.payment_failed",
].join(",");
await start("firebase", ["emulators:start", "--project", PROJECT, "--only", "auth,firestore,functions"], "emulators.log", "All emulators ready");
await start("stripe", ["listen", "--api-key", key, "--events", events, "--forward-to", `${FUNCTIONS}/handleWebhookEvents`], "listen.log", "Ready!");

let product, price;
await step("1. product and price sync", async () => {
    product = (await stripe.products.list({ limit: 100, active: true })).data.find((p) => p.metadata.fuego_kit_test === MARK);
    product ??= await stripe.products.create({ name: "Fuego kit test: Premium", metadata: { firebaseRole: ROLE, fuego_kit_test: MARK } });
    price = (await stripe.prices.list({ product: product.id, active: true, limit: 20 })).data.find((p) => p.unit_amount === 1500 && p.recurring?.interval === "month");
    price ??= await stripe.prices.create({ product: product.id, currency: "usd", unit_amount: 1500, recurring: { interval: "month" } });
    // Touch both, so that this run's empty Firestore receives them.
    await stripe.products.update(product.id, { metadata: { synced_at: String(Date.now()) } });
    await stripe.prices.update(price.id, { metadata: { synced_at: String(Date.now()) } });
    const doc = await waitFor(() => readDoc(`products/${product.id}`).then((d) => (d?.metadata?.synced_at ? d : null)), 60_000, "the product document");
    const priceDoc = await waitFor(() => readDoc(`products/${product.id}/prices/${price.id}`), 60_000, "the price document");
    check(doc.role === ROLE, `product role ${doc.role}`);
    check(priceDoc.unit_amount === 1500 && priceDoc.interval === "month" && priceDoc.active === true, `price document ${JSON.stringify(priceDoc)}`);
    return `products/${product.id} (role ${doc.role}), price ${price.id}`;
});

const email = `kit-test-${Date.now()}@example.com`;
const signUp = await (await fetch(`${AUTH}/accounts:signUp?key=fake`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: "secret123", returnSecureToken: true }) })).json();
const { localId: uid, idToken } = signUp;
const urls = { success_url: "http://localhost:5000/success", cancel_url: "http://localhost:5000/cancel" };
let session, customer;

await step("2. checkout field checks (no session, no Stripe object)", async () => {
    const refused = [
        ["trial-over-max", { price: price.id, trial_period_days: 14, ...urls }],
        ["trial-if-required", { price: price.id, trial_period_days: 14, payment_method_collection: "if_required", ...urls }],
        ["price-data", { line_items: [{ quantity: 1, price_data: { currency: "usd", unit_amount: 1500, product: product.id, recurring: { interval: "month" } } }], ...urls }],
        ["mobile-trial", { client: "mobile", mode: "subscription", price: price.id, trial_period_days: 14 }],
    ];
    const messages = [];
    for (const [id, data] of refused) {
        const doc = await checkout(idToken, uid, id, data);
        check(doc.error?.message && !doc.sessionId, `${id} was not refused: ${JSON.stringify(doc)}`);
        messages.push(`${id}: ${doc.error.message}`);
    }
    return messages.join("; ");
});

await step("3. checkout session with a test card", async () => {
    const doc = await checkout(idToken, uid, "release-checkout", { price: price.id, ...urls });
    check(doc.sessionId && doc.url, `no session: ${JSON.stringify(doc.error ?? doc)}`);
    session = doc.sessionId;
    customer = (await readDoc(`customers/${uid}`)).stripeId;
    console.log(`\n      Open this URL, pay with 4242 4242 4242 4242, any future expiry, any CVC:\n      ${doc.url}\n      (waiting ${payMinutes} minutes)\n`);
    const paid = await waitFor(async () => {
        const s = await stripe.checkout.sessions.retrieve(session);
        return s.status === "complete" ? s : null;
    }, payMinutes * 60_000, "the payment on the Checkout page");
    return `session ${session} complete, subscription ${paid.subscription}`;
});

let subscription;
await step("4. subscription document and stripeRole claim", async () => {
    const docs = await waitFor(async () => {
        const subs = await listDocs(`customers/${uid}/subscriptions`);
        return subs.some((s) => s.status === "active") ? subs : null;
    }, 60_000, "an active subscription document");
    const doc = docs.find((s) => s.status === "active");
    subscription = doc.id;
    check(doc.role === ROLE, `role ${doc.role}`);
    check(doc.price === `products/${product.id}/prices/${price.id}`, `price ${doc.price}`);
    const claims = await waitFor(() => claimsOf(uid).then((c) => (c.stripeRole ? c : null)), 30_000, "the claim");
    check(claims.stripeRole === ROLE, `claims ${JSON.stringify(claims)}`);
    const payments = (await stripe.invoices.list({ subscription, limit: 1 })).data[0];
    return `subscriptions/${subscription} active, stripeRole ${claims.stripeRole}, first invoice ${payments?.status} ${payments?.amount_paid}`;
});

await step("5. customer portal link", async () => {
    const res = await fetch(`${FUNCTIONS}/createPortalLink`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}` }, body: JSON.stringify({ data: { returnUrl: "http://localhost:5000/account" } }) });
    const body = await res.json();
    check(res.ok && /^https:\/\/billing\.stripe\.com\//.test(body.result?.url ?? ""), `answer ${res.status} ${JSON.stringify(body.error ?? {})}`);
    check(body.result.customer === customer, `portal for ${body.result.customer}, not ${customer}`);
    const anonymous = await fetch(`${FUNCTIONS}/createPortalLink`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ data: {} }) });
    check(anonymous.status === 401, `unauthenticated call answered ${anonymous.status}`);
    return "a billing.stripe.com session for the user's customer; 401 without a user";
});

await step("6. cancellation", async () => {
    check(subscription, "no subscription from step 4");
    await stripe.subscriptions.cancel(subscription);
    await waitFor(() => readDoc(`customers/${uid}/subscriptions/${subscription}`).then((d) => d?.status === "canceled"), 60_000, "the canceled document");
    const claims = await waitFor(() => claimsOf(uid).then((c) => (c.stripeRole === null ? c : null)), 30_000, "the claim removed");
    return `subscriptions/${subscription} canceled, stripeRole ${claims.stripeRole}`;
});

await step(`7. user deletion with DELETE_STRIPE_CUSTOMERS ${args.delete}`, async () => {
    check(customer, "no Stripe customer");
    const del = await fetch(`${AUTH}/projects/${PROJECT}/accounts:delete`, { method: "POST", headers: OWNER, body: JSON.stringify({ localId: uid }) });
    check(del.ok, `delete answered ${del.status}`);
    if (args.delete === "on") {
        await waitFor(() => stripe.customers.retrieve(customer).then((c) => c.deleted === true), 60_000, "the Stripe customer deleted");
        return `Stripe customer ${customer} deleted`;
    }
    await new Promise((r) => setTimeout(r, 20_000));
    const c = await stripe.customers.retrieve(customer);
    check(!c.deleted, "the Stripe customer was deleted");
    await stripe.customers.del(customer); // clean up the test account
    return `Stripe customer ${customer} kept (deleted afterwards by the script)`;
});

stopAll();
const failed = results.filter(([, r]) => r === "FAIL").length;
console.log(`\n${results.length - failed} passed, ${failed} failed. Logs: tests/test-mode/.work/ (keys masked; delete the folder when done).`);
process.exit(failed);
