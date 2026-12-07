// The checks on a checkout_sessions document's fields (src/checkout-fields.ts).
import { describe, expect, it } from "vitest";
import { checkCheckoutFields, checkCheckoutPrices, namedPrices } from "../src/checkout-fields";

const ok = null;
/** MAX_CLIENT_TRIAL_DAYS of the instance in these cases. */
const limits = { maxTrialDays: 30 };

describe("checkCheckoutFields", () => {
    it.each([
        ["a price", { price: "price_1" }, ok],
        ["a price and a quantity", { price: "price_1", quantity: 3 }, ok],
        ["no price (web setup)", { mode: "setup" }, ok],
        ["line items naming prices", { line_items: [{ price: "price_1", quantity: 2, tax_rates: ["txr_1"] }, { price: "price_2" }] }, ok],
        [
            "every allowed line item key",
            { line_items: [{ price: "price_1", quantity: 1, adjustable_quantity: { enabled: true }, tax_rates: [], dynamic_tax_rates: [] }] },
            ok,
        ],
        ["a web trial that collects a payment method", { price: "price_1", trial_period_days: 7 }, ok],
        ["a web trial of MAX_CLIENT_TRIAL_DAYS", { price: "price_1", trial_period_days: 30 }, ok],
        ["a trial in a web payment, which is not sent", { mode: "payment", price: "price_1", trial_period_days: 365 }, ok],
        ["a web trial with payment_method_collection always", { price: "price_1", trial_period_days: 7, payment_method_collection: "always" }, ok],
        ["payment_method_collection if_required without a trial", { price: "price_1", payment_method_collection: "if_required" }, ok],
        ["a trial of null", { price: "price_1", trial_period_days: null, payment_method_collection: "if_required" }, ok],
        ["a mobile payment", { client: "mobile", mode: "payment", amount: 1000, currency: "eur" }, ok],
        ["a mobile subscription", { client: "mobile", mode: "subscription", price: "price_1" }, ok],
        ["price_data", { line_items: [{ price_data: { currency: "eur", unit_amount: 1 } }] }, "line_items[0].price_data is not supported: name an existing price with price."],
        ["price_data next to a price", { line_items: [{ price: "price_1" }, { price: "price_2", price_data: {} }] }, "line_items[1].price_data is not supported: name an existing price with price."],
        ["another line item key", { line_items: [{ price: "price_1", discounts: [] }] }, "line_items[0].discounts is not supported."],
        ["a line item without a price", { line_items: [{ quantity: 1 }] }, "line_items[0].price must be the id of a price."],
        ["a line item whose price is not a string", { line_items: [{ price: { id: "price_1" } }] }, "line_items[0].price must be the id of a price."],
        ["a line item quantity of 0", { line_items: [{ price: "price_1", quantity: 0 }] }, "line_items[0].quantity must be a positive whole number."],
        ["a fractional line item quantity", { line_items: [{ price: "price_1", quantity: 1.5 }] }, "line_items[0].quantity must be a positive whole number."],
        ["a line item that is not an object", { line_items: ["price_1"] }, "line_items[0] must be an object."],
        ["empty line items", { line_items: [] }, "line_items must be a list of at least one item."],
        ["line items that are not a list", { line_items: { price: "price_1" } }, "line_items must be a list of at least one item."],
        ["line items on mobile", { client: "mobile", mode: "subscription", line_items: [{ price: "price_1" }] }, "line_items is not supported with client 'mobile'."],
        ["a price that is not a string", { price: 42 }, "price must be the id of a price."],
        ["an empty price", { price: "" }, "price must be the id of a price."],
        ["a quantity of 0", { price: "price_1", quantity: 0 }, "quantity must be a positive whole number."],
        ["a web trial with payment_method_collection if_required", { price: "price_1", trial_period_days: 7, payment_method_collection: "if_required" }, "A trial needs payment_method_collection 'always'."],
        ["a mobile trial", { client: "mobile", mode: "subscription", price: "price_1", trial_period_days: 7 }, "trial_period_days is not supported with client 'mobile'."],
        ["a web trial longer than MAX_CLIENT_TRIAL_DAYS", { price: "price_1", trial_period_days: 31 }, "trial_period_days must be at most 30 (MAX_CLIENT_TRIAL_DAYS)."],
        ["a web trial of 0 days", { price: "price_1", trial_period_days: 0 }, "trial_period_days must be a positive whole number."],
        ["a fractional web trial", { price: "price_1", trial_period_days: 1.5 }, "trial_period_days must be a positive whole number."],
        ["a web trial given as text", { price: "price_1", trial_period_days: "7" }, "trial_period_days must be a positive whole number."],
    ])("%s", (_name, data, expected) => {
        expect(checkCheckoutFields(data, limits)).toBe(expected);
    });

    it("accepts no trial while MAX_CLIENT_TRIAL_DAYS is 0, the default", () => {
        const none = { maxTrialDays: 0 };
        expect(checkCheckoutFields({ price: "price_1", trial_period_days: 1 }, none)).toBe("trial_period_days is not accepted (MAX_CLIENT_TRIAL_DAYS is 0).");
        expect(checkCheckoutFields({ price: "price_1" }, none)).toBe(ok);
        expect(checkCheckoutFields({ price: "price_1", trial_period_days: null }, none)).toBe(ok);
    });
});

describe("namedPrices", () => {
    it.each([
        ["the price of a web session", { price: "price_1" }, ["price_1"]],
        ["the line items, each once, in place of price", { price: "price_x", line_items: [{ price: "price_1" }, { price: "price_2" }, { price: "price_1" }] }, ["price_1", "price_2"]],
        ["the price of a mobile subscription", { client: "mobile", mode: "subscription", price: "price_1" }, ["price_1"]],
        ["none for a mobile payment", { client: "mobile", mode: "payment", price: "price_1" }, []],
        ["none for a mobile setup", { client: "mobile", mode: "setup", price: "price_1" }, []],
        ["none for an unknown client", { client: "desktop", price: "price_1" }, []],
    ])("%s", (_name, data, expected) => {
        expect(namedPrices(data)).toEqual(expected);
    });
});

describe("checkCheckoutPrices", () => {
    type P = { active: boolean };
    const prices = (byId: Record<string, P | Error>) => ({
        retrieve: async (id: string) => {
            const p = byId[id];
            if (p instanceof Error) throw p;
            if (!p) throw Object.assign(new Error(`No such price: '${id}'`), { code: "resource_missing" });
            return { id, ...p };
        },
    });

    it("passes active prices", async () => {
        await expect(checkCheckoutPrices({ price: "price_1" }, prices({ price_1: { active: true } }) as never)).resolves.toBeUndefined();
    });

    it("refuses an inactive price", async () => {
        await expect(
            checkCheckoutPrices({ line_items: [{ price: "price_1" }, { price: "price_2" }] }, prices({ price_1: { active: true }, price_2: { active: false } }) as never),
        ).rejects.toThrow("Price price_2 is not active.");
    });

    it("refuses a price that does not exist", async () => {
        await expect(checkCheckoutPrices({ price: "price_gone" }, prices({}) as never)).rejects.toThrow("Price price_gone does not exist.");
    });

    it("lets any other Stripe error through", async () => {
        await expect(checkCheckoutPrices({ price: "price_1" }, prices({ price_1: new Error("Invalid API Key provided") }) as never)).rejects.toThrow(
            "Invalid API Key provided",
        );
    });
});
