import { describe, expect, it } from "vitest";
import { listValue } from "../src/params.js";

describe("listValue", () => {
    // What ListParam.value() does with the emulator's form: JSON.parse throws.
    const failing = { name: "EVENTS", value: (): string[] => JSON.parse("created,updated") };
    it("uses the param's own value when it parses", () => {
        expect(listValue({ name: "EVENTS", value: () => ["a"] }, {})).toEqual(["a"]);
    });
    it("reads the emulator's comma-separated form", () => {
        expect(listValue(failing, { EVENTS: "created,updated" })).toEqual(["created", "updated"]);
        expect(listValue(failing, { EVENTS: "" })).toEqual([]);
        expect(listValue(failing, {})).toEqual([]);
    });
});
