// Port rule 7: the extension's params (tests/fixtures/extension.yaml, a copy
// of firestore-stripe-payments 0.3.12's) against the kit's deploy manifest.
// Every difference would be a setting Fuego's migration assistant cannot
// carry over from an installed extension.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { compareParams, type KitParam, readExtensionParams } from "../../_common/src/extension-params.js";

const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
const manifest = () => JSON.parse(read("./manifest.snapshot.json")) as { params: KitParam[]; functions: unknown[] };

// An int in the kit (minInstances takes a number), a string in extension.yaml,
// which has no number type. Checked on its own below.
const MIN_INSTANCES = "CREATE_CHECKOUT_SESSION_MIN_INSTANCES";

it("declares the extension's params, carried over unchanged", () => {
    const extension = readExtensionParams(read("./fixtures/extension.yaml"));
    expect(extension.map((p) => p.param)).toEqual([
        "LOCATION",
        "PRODUCTS_COLLECTION",
        "CUSTOMERS_COLLECTION",
        "STRIPE_CONFIG_COLLECTION",
        "SYNC_USERS_ON_CREATE",
        "DELETE_STRIPE_CUSTOMERS",
        "STRIPE_API_KEY",
        "STRIPE_WEBHOOK_SECRET",
        MIN_INSTANCES,
    ]);
    expect(
        compareParams(
            extension.filter((p) => p.param !== MIN_INSTANCES),
            manifest().params.filter((p) => p.name !== MIN_INSTANCES),
            {
                notPorted: { LOCATION: "a migration turns it into the functions' region (FUNCTION_DEFAULT_REGION, setGlobalOptions)" },
                added: {
                    DATABASE_REGION: "a 2nd gen Firestore trigger must run in a region allowed for the database; empty keeps the extension's placement",
                    MAX_CLIENT_TRIAL_DAYS: "bounds the trial a checkout document may ask for; the extension sent any",
                },
            },
        ),
    ).toEqual([]);
});

it("keeps CREATE_CHECKOUT_SESSION_MIN_INSTANCES' label, description and default, as an int", () => {
    const ext = readExtensionParams(read("./fixtures/extension.yaml")).find((p) => p.param === MIN_INSTANCES)!;
    const kit = manifest().params.find((p) => p.name === MIN_INSTANCES)!;
    expect(ext.type).toBeUndefined();
    expect(kit.type).toBe("int");
    expect(kit.label).toBe(ext.label);
    expect(kit.description).toBe(String(ext.description).replace(/\s+/g, " ").trim());
    expect(String(kit.default)).toBe(String(ext.default));
    // Fuego's installer checks an int value with strconv.ParseInt, so the
    // extension's stored "0" (or "1") is accepted as it is.
    expect(Number.isInteger(Number(String(ext.default)))).toBe(true);
});

it("STRIPE_API_KEY and STRIPE_WEBHOOK_SECRET stay secrets, so a migration binds the extension's", () => {
    const params = manifest().params;
    expect(params.find((p) => p.name === "STRIPE_API_KEY")?.type).toBe("secret");
    expect(params.find((p) => p.name === "STRIPE_WEBHOOK_SECRET")?.type).toBe("secret");
});

it("keeps the extension's six function names, as 2nd gen triggers", () => {
    expect(manifest().functions).toEqual([
        {
            name: "createCheckoutSession",
            trigger: "firestore",
            eventType: "google.cloud.firestore.document.v1.created",
            resource: "{{ params.CUSTOMERS_COLLECTION }}/{uid}/checkout_sessions/{id}",
        },
        { name: "createCustomer", trigger: "auth", eventType: "google.firebase.auth.user.v2.created" },
        { name: "createPortalLink", trigger: "callable" },
        { name: "handleWebhookEvents", trigger: "https" },
        {
            name: "onCustomerDataDeleted",
            trigger: "firestore",
            eventType: "google.cloud.firestore.document.v1.deleted",
            resource: "{{ params.CUSTOMERS_COLLECTION }}/{uid}",
        },
        { name: "onUserDeleted", trigger: "auth", eventType: "google.firebase.auth.user.v2.deleted" },
    ]);
});
