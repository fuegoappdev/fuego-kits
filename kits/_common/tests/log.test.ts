import { describe, expect, it } from "vitest";
import { instanceId, kitLogger } from "../src/log.js";

function recorder() {
    const lines: Array<[string, string, Record<string, unknown>]> = [];
    const at = (level: string) => (message: string, fields: Record<string, unknown>) => lines.push([level, message, fields]);
    return { lines, sink: { debug: at("debug"), info: at("info"), warn: at("warn"), error: at("error") } };
}

describe("kitLogger", () => {
    it("carries kit, instance and mode, and names the mode in the message", () => {
        const { lines, sink } = recorder();
        kitLogger({ kit: "hello-kit", instance: "a", mode: "simulate" }, sink).info("would delete", { count: 3 });
        expect(lines).toEqual([["info", "[simulate] would delete", { kit: "hello-kit", instance: "a", mode: "simulate", count: 3 }]]);
    });
    it("has no prefix without a mode, and keeps fixed fields with with()", () => {
        const { lines, sink } = recorder();
        kitLogger({ kit: "k", instance: "i" }, sink).with({ runId: "r1" }).warn("page", { page: 2 });
        expect(lines).toEqual([["warn", "page", { kit: "k", instance: "i", runId: "r1", page: 2 }]]);
    });
    it("reads the instance id, local outside a kit", () => {
        expect(instanceId({ FIREBASE_KIT_INSTANCE_ID: "abc" })).toBe("abc");
        expect(instanceId({})).toBe("local");
    });
});
