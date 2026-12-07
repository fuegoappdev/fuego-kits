import { describe, expect, it } from "vitest";
import { shouldSend } from "../src/filters.js";

const all = { events: ["created", "updated", "deleted"] as const, watchFields: [] as string[][] };

describe("shouldSend", () => {
    it("follows EVENTS", () => {
        const onlyDeleted = { ...all, events: ["deleted" as const] };
        expect(shouldSend("deleted", ["a"], onlyDeleted)).toBe(true);
        expect(shouldSend("created", ["a"], onlyDeleted)).toBe(false);
        expect(shouldSend("updated", ["a"], onlyDeleted)).toBe(false);
    });
    it("sends an update only when a watched field changed", () => {
        const watch = { ...all, watchFields: [["status"], ["address", "city"]] };
        expect(shouldSend("updated", ["title"], watch)).toBe(false);
        expect(shouldSend("updated", ["status"], watch)).toBe(true);
        expect(shouldSend("updated", ["address.city"], watch)).toBe(true);
        expect(shouldSend("updated", ["address"], watch)).toBe(true);
        expect(shouldSend("updated", ["address.zip"], watch)).toBe(false);
        expect(shouldSend("updated", ["`status.x`"], watch)).toBe(false);
    });
    it("ignores the watched fields for created and deleted", () => {
        const watch = { ...all, watchFields: [["status"]] };
        expect(shouldSend("created", ["title"], watch)).toBe(true);
        expect(shouldSend("deleted", ["title"], watch)).toBe(true);
    });
});
