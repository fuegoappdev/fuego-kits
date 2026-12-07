import { describe, expect, it } from "vitest";
import { enforces, modePrefix, parseMode } from "../src/mode.js";

describe("parseMode", () => {
    it("is enforce only for exactly enforce", () => {
        expect(parseMode("enforce")).toBe("enforce");
        expect(parseMode(" Enforce ")).toBe("enforce");
    });
    it("falls back to simulate for anything else", () => {
        for (const v of [undefined, null, "", "simulate", "enforced", "yes", "true"]) {
            expect(parseMode(v)).toBe("simulate");
        }
    });
    it("tells whether the kit may write and prefixes logs", () => {
        expect(enforces("enforce")).toBe(true);
        expect(enforces("simulate")).toBe(false);
        expect(modePrefix("simulate")).toBe("[simulate]");
    });
});
