import { describe, expect, it } from "vitest";
import type { Config } from "../src/config.js";
import { buildEntry, documentSize, type WrittenEvent } from "../src/entry.js";

const base: Config = { historyLocation: "subcollection", historyName: "_history", store: "after", ignoreFields: [], retentionDays: 0 };
const snap = (data?: Record<string, unknown>) => ({ exists: data !== undefined, data: () => data });
function ev(before?: Record<string, unknown>, after?: Record<string, unknown>, extra: Partial<WrittenEvent> = {}): WrittenEvent {
    return { id: "evt-1", time: "2026-12-06T10:00:00.000Z", document: "users/u1/orders/o1", authType: "unknown", authId: "uid-7", data: { before: snap(before), after: snap(after) }, ...extra };
}

describe("buildEntry", () => {
    it("tells created, updated and deleted apart", () => {
        expect(buildEntry(ev(undefined, { a: 1 }), base)?.data.type).toBe("created");
        expect(buildEntry(ev({ a: 1 }, { a: 2 }), base)?.data.type).toBe("updated");
        expect(buildEntry(ev({ a: 1 }, undefined), base)?.data.type).toBe("deleted");
    });
    it("writes path, time, event id, actor and changed fields under the document", () => {
        const e = buildEntry(ev({ a: 1, b: 1 }, { a: 2, b: 1 }), base)!;
        expect(e.path).toBe("users/u1/orders/o1/_history/evt-1");
        expect(e.data).toEqual({
            path: "users/u1/orders/o1",
            type: "updated",
            at: new Date("2026-12-06T10:00:00.000Z"),
            eventId: "evt-1",
            actor: { type: "unknown", id: "uid-7" },
            changedFields: ["a"],
            after: { a: 2, b: 1 },
        });
    });
    it("leaves the actor id out when Firestore gives none", () => {
        const e = buildEntry(ev(undefined, { a: 1 }, { authType: "unauthenticated", authId: undefined }), base)!;
        expect(e.data.actor).toEqual({ type: "unauthenticated" });
        expect(buildEntry(ev(undefined, { a: 1 }, { authType: undefined, authId: undefined }), base)!.data.actor).toEqual({ type: "unknown" });
    });
    it("STORE after: no after on a delete", () => {
        expect(buildEntry(ev({ a: 1 }, undefined), base)!.data).not.toHaveProperty("after");
    });
    it("STORE before-and-after", () => {
        const c = { ...base, store: "before-and-after" as const };
        expect(buildEntry(ev({ a: 1 }, { a: 2 }), c)!.data).toMatchObject({ before: { a: 1 }, after: { a: 2 } });
        const created = buildEntry(ev(undefined, { a: 2 }), c)!.data;
        expect(created).not.toHaveProperty("before");
    });
    it("STORE changed-fields: the new values and the removed fields", () => {
        const c = { ...base, store: "changed-fields" as const };
        const e = buildEntry(ev({ a: 1, m: { x: 1, y: 1 }, gone: 1, same: 1 }, { a: 2, m: { x: 2, y: 1 }, same: 1 }), c)!.data;
        expect(e.changes).toEqual({ a: 2, m: { x: 2 } });
        expect(e.removedFields).toEqual(["gone"]);
        expect(e).not.toHaveProperty("after");
        expect(e).not.toHaveProperty("before");
        expect(buildEntry(ev({ a: 1 }, undefined), c)!.data).toMatchObject({ removedFields: ["a"] });
    });
    it("IGNORE_FIELDS: an update of ignored fields only records nothing", () => {
        const c = { ...base, ignoreFields: [["updatedAt"], ["meta", "seen"]] };
        expect(buildEntry(ev({ updatedAt: 1, meta: { seen: 1 } }, { updatedAt: 2, meta: { seen: 2 } }), c)).toBeNull();
        expect(buildEntry(ev({ meta: { seen: 1, k: 1 } }, { meta: { seen: 2, k: 2 } }), c)!.data.changedFields).toEqual(["meta.k", "meta.seen"]);
    });
    it("IGNORE_FIELDS: ignored fields are still stored when something else changed", () => {
        const c = { ...base, ignoreFields: [["updatedAt"]] };
        expect(buildEntry(ev({ updatedAt: 1, a: 1 }, { updatedAt: 2, a: 2 }), { ...c, store: "changed-fields" })!.data.changes).toEqual({ updatedAt: 2, a: 2 });
        const e = buildEntry(ev({ updatedAt: 1, a: 1 }, { updatedAt: 2, a: 2 }), c)!.data;
        expect(e.changedFields).toEqual(["a", "updatedAt"]);
        expect(e.after).toEqual({ updatedAt: 2, a: 2 });
    });
    it("a write that changes nothing records nothing", () => {
        expect(buildEntry(ev({ a: 1 }, { a: 1 }), base)).toBeNull();
    });
    it("location collection: one top-level collection with query fields", () => {
        const e = buildEntry(ev(undefined, { a: 1 }), { ...base, historyLocation: "collection", historyName: "audit" })!;
        expect(e.path).toBe("audit/evt-1");
        expect(e.data).toMatchObject({ path: "users/u1/orders/o1", collection: "users/u1/orders", documentId: "o1" });
    });
    it("RETENTION_DAYS sets expireAt", () => {
        const e = buildEntry(ev(undefined, { a: 1 }), { ...base, retentionDays: 30 })!;
        expect(e.data.expireAt).toEqual(new Date(Date.parse("2026-12-06T10:00:00.000Z") + 30 * 86_400_000));
        expect(buildEntry(ev(undefined, { a: 1 }), base)!.data).not.toHaveProperty("expireAt");
    });
    it("never records a path inside the history", () => {
        expect(buildEntry(ev(undefined, { a: 1 }, { document: "users/u1/_history/e0" }), base)).toBeNull();
        expect(buildEntry(ev(undefined, { a: 1 }, { document: "_history/e0" }), { ...base, historyLocation: "collection" })).toBeNull();
        expect(buildEntry(ev(undefined, { a: 1 }, { document: "users/u1/_history/e0/x/y" }), base)).toBeNull();
    });
    it("drops before, then after, when the entry would pass 900 KiB", () => {
        const big = "x".repeat(500 * 1024);
        const c = { ...base, store: "before-and-after" as const };
        const one = buildEntry(ev({ s: big }, { s: big + "y" }), c)!.data;
        expect(one).toMatchObject({ truncated: true, after: { s: big + "y" } });
        expect(one).not.toHaveProperty("before");
        const huge = "x".repeat(950 * 1024);
        const two = buildEntry(ev({ s: "a" }, { s: huge }), c)!.data;
        expect(two).toMatchObject({ truncated: true, changedFields: ["s"] });
        expect(two).not.toHaveProperty("after");
        expect(two).not.toHaveProperty("before");
        expect(buildEntry(ev({ s: "a" }, { s: huge }), { ...base, store: "changed-fields" })!.data).not.toHaveProperty("changes");
    });
});

describe("documentSize", () => {
    it("follows Firestore's storage size rules", () => {
        // name "c/d": 2 + 2 + 16 = 20; fields: "a"(2)+"xy"(3) + "n"(2)+8 + "m"(2)+{"b"(2)+true(1)} = 20; plus 32 per document
        expect(documentSize("c/d", { a: "xy", n: 1, m: { b: true } })).toBe(20 + 20 + 32);
    });
});

import { configFromValues } from "../src/config.js";
describe("configFromValues", () => {
    it("falls back to the defaults and splits ignored fields", () => {
        expect(configFromValues({ historyLocation: "x", historyName: " ", store: "?", ignoreFields: [" a.b ", ""], retentionDays: -3 })).toEqual({
            historyLocation: "subcollection",
            historyName: "_history",
            store: "after",
            ignoreFields: [["a", "b"]],
            retentionDays: 0,
        });
        expect(configFromValues({ historyLocation: "Collection", historyName: "audit", store: "changed-fields", ignoreFields: [], retentionDays: 7 })).toMatchObject({ historyLocation: "collection", store: "changed-fields", retentionDays: 7 });
    });
});
