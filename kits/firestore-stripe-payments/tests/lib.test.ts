// The "./lib" export (src/lib.ts): plain functions and types, nothing that
// runs on import. The built file must load without firebase-functions,
// firebase-admin or the Stripe client.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import pkg from "../package.json";

const built = new URL("../lib/lib.js", import.meta.url);

describe("./lib", () => {
    it("is the package's ./lib export", () => {
        expect(pkg.exports["./lib"]).toEqual({ types: "./lib/lib.d.ts", default: "./lib/lib.js" });
    });

    it("requires no npm package", () => {
        const text = readFileSync(built, "utf8");
        expect(text).not.toMatch(/require\(["'](firebase-functions|firebase-admin|stripe)[^"']*["']\)/);
        expect(text).not.toMatch(/from ["'](firebase-functions|firebase-admin|stripe)[^"']*["']/);
    });

    it("exports the checkout field checks", () => {
        const lib = createRequire(import.meta.url)(built.pathname);
        expect(Object.keys(lib).sort()).toEqual(["ALLOWED_LINE_ITEM_KEYS", "checkCheckoutFields", "checkCheckoutPrices", "namedPrices"]);
        expect(lib.checkCheckoutFields({ line_items: [{ price_data: {} }] }, { maxTrialDays: 0 })).toBe(
            "line_items[0].price_data is not supported: name an existing price with price.",
        );
    });
});
