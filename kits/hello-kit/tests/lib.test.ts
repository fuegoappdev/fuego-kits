import { describe, expect, it } from "vitest";
import { kitLogger } from "../../_common/src/log.js";
import { greet, MAX_GREETING } from "../src/lib.js";

function memoryLog() {
    const lines: Array<[string, Record<string, unknown>]> = [];
    const at = (m: string, f: Record<string, unknown>) => lines.push([m, f]);
    return { lines, log: kitLogger({ kit: "hello-kit", instance: "test" }, { debug: at, info: at, warn: at, error: at }) };
}

describe("greet", () => {
    it("logs the greeting with the kit and instance", () => {
        const { lines, log } = memoryLog();
        expect(greet({ greeting: " Ciao " }, log)).toBe("Ciao");
        expect(lines).toEqual([["Ciao", { kit: "hello-kit", instance: "test" }]]);
    });
    it("falls back on an empty greeting and cuts a long one", () => {
        expect(greet({ greeting: "  " }, memoryLog().log)).toBe("Hello");
        expect(greet({ greeting: "x".repeat(500) }, memoryLog().log)).toHaveLength(MAX_GREETING);
    });
});
