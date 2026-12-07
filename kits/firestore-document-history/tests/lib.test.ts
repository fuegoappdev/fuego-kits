import { describe, expect, it } from "vitest";
import { kitLogger } from "../../_common/src/log.js";
import type { Config } from "../src/config.js";
import { type HistoryDb, recordChange } from "../src/lib.js";

const config: Config = { historyLocation: "subcollection", historyName: "_history", store: "after", ignoreFields: [["updatedAt"]], retentionDays: 0 };
const snap = (data?: Record<string, unknown>) => ({ exists: data !== undefined, data: () => data });
const event = (before?: Record<string, unknown>, after?: Record<string, unknown>) => ({
    id: "e1",
    time: "2026-12-06T10:00:00Z",
    document: "users/u1",
    authType: "service_account",
    authId: "sa@p.iam.gserviceaccount.com",
    data: { before: snap(before), after: snap(after) },
});

function setup(fail?: unknown) {
    const created: { path: string; data: Record<string, unknown> }[] = [];
    const lines: string[] = [];
    const sink = { debug: (m: string) => lines.push(m), info: (m: string) => lines.push(m), warn: (m: string) => lines.push(m), error: (m: string) => lines.push(m) };
    const db: HistoryDb = {
        create: async (path, data) => {
            if (fail) throw fail;
            created.push({ path, data });
        },
    };
    return { created, lines, db, log: kitLogger({ kit: "firestore-document-history", instance: "test" }, sink) };
}

describe("recordChange", () => {
    it("creates the entry on the event id", async () => {
        const s = setup();
        expect(await recordChange(event(undefined, { a: 1 }), config, s.db, s.log)).toBe("recorded");
        expect(s.created).toHaveLength(1);
        expect(s.created[0]!.path).toBe("users/u1/_history/e1");
        expect(s.created[0]!.data.actor).toEqual({ type: "service_account", id: "sa@p.iam.gserviceaccount.com" });
    });
    it("writes nothing when the entry is skipped", async () => {
        const s = setup();
        expect(await recordChange(event({ updatedAt: 1 }, { updatedAt: 2 }), config, s.db, s.log)).toBe("skipped");
        expect(s.created).toHaveLength(0);
    });
    it("takes ALREADY_EXISTS as success (a retried event)", async () => {
        for (const code of [6, "already-exists", "ALREADY_EXISTS"]) {
            const s = setup(Object.assign(new Error("exists"), { code }));
            expect(await recordChange(event(undefined, { a: 1 }), config, s.db, s.log)).toBe("duplicate");
        }
    });
    it("throws any other failure, so the event is retried", async () => {
        const s = setup(Object.assign(new Error("unavailable"), { code: 14 }));
        await expect(recordChange(event(undefined, { a: 1 }), config, s.db, s.log)).rejects.toThrow("unavailable");
    });
    it("never logs document content", async () => {
        const s = setup();
        await recordChange(event(undefined, { secret: "hunter2" }), config, s.db, s.log);
        expect(s.lines.join("\n")).not.toContain("hunter2");
    });
});
