import { describe, expect, it } from "vitest";
import { signatureHeader, signingEnabled } from "../src/sign.js";

describe("signatureHeader", () => {
    it("matches a vector computed with openssl", () => {
        // printf '%s' '1765015200.{"id":"evt-1","type":"created"}' | openssl dgst -sha256 -hmac 'whsec_test'
        expect(signatureHeader("whsec_test", '{"id":"evt-1","type":"created"}', 1765015200)).toBe(
            "t=1765015200,v1=7acb55d6d2bc8fe863cffdefb7806b366789ecac5450da00bc9e5f00a9c1ed9f",
        );
    });
});

describe("signingEnabled", () => {
    it("is off for the placeholder and for a blank value", () => {
        for (const v of ["none", " NONE ", "", "  "]) {
            expect(signingEnabled(v), JSON.stringify(v)).toBe(false);
        }
        expect(signingEnabled("whsec_x")).toBe(true);
    });
});
