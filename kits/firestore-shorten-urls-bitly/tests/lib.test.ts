import { describe, expect, it } from "vitest";
import { kitLogger } from "../../_common/src/log.js";
import { runOnce } from "../src/lib.js";

function memoryLog() {
    const lines: string[] = [];
    const sink = { debug: (m: string) => lines.push(m), info: (m: string) => lines.push(m), warn: (m: string) => lines.push(m), error: (m: string) => lines.push(m) };
    return { lines, log: (mode: "simulate" | "enforce") => kitLogger({ kit: "firestore-shorten-urls-bitly", instance: "test", mode }, sink) };
}

describe("runOnce", () => {
    it("changes nothing in simulate mode and says so", async () => {
        const { lines, log } = memoryLog();
        expect(await runOnce({ mode: "simulate" }, log("simulate"))).toEqual({ changed: 0 });
        expect(lines.every((l) => l.startsWith("[simulate] "))).toBe(true);
    });
});
