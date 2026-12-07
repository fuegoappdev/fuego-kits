import { describe, expect, it } from "vitest";
import { cleanPrefixes, parseQueueDoc, targetAllowed } from "../src/queue.js";

const ts = (ms: number) => ({ toMillis: () => ms });
const T = ts(1_000);

describe("parseQueueDoc", () => {
    const ok = (data: Record<string, unknown>, id = "q1") => {
        const r = parseQueueDoc(data, id);
        if (!r.ok) throw new Error(`expected ok, got ${r.code}`);
        return r.write;
    };
    const code = (data: Record<string, unknown>) => {
        const r = parseQueueDoc(data, "q1");
        return r.ok ? "ok" : r.code;
    };

    it("reads a set to a document path, set being the default op", () => {
        expect(ok({ deliverTime: T, path: "posts/p1", data: { a: 1 } })).toEqual({
            path: "posts/p1",
            op: "set",
            data: { a: 1 },
            deliverTime: 1_000,
            invalidAfterTime: undefined,
        });
    });

    it("gives a collection target the queue document's id", () => {
        expect(ok({ deliverTime: T, collection: "posts", data: {} }, "abc").path).toBe("posts/abc");
        expect(ok({ deliverTime: T, collection: "/users/u1/posts/", data: {} }, "abc").path).toBe("users/u1/posts/abc");
    });

    it.each(["set", "merge", "update", "create", "delete"])("accepts op %s", (op) => {
        expect(ok({ deliverTime: T, path: "a/b", op, data: { x: 1 } }).op).toBe(op);
    });

    it("needs no data for a delete and drops any given", () => {
        expect(ok({ deliverTime: T, path: "a/b", op: "delete" }).data).toBeUndefined();
        expect(ok({ deliverTime: T, path: "a/b", op: "delete", data: { x: 1 } }).data).toBeUndefined();
    });

    it("reads invalidAfterTime", () => {
        expect(ok({ deliverTime: T, path: "a/b", data: {}, invalidAfterTime: ts(5) }).invalidAfterTime).toBe(5);
    });

    it.each<[string, Record<string, unknown>]>([
        ["bad-deliver-time", { path: "a/b", data: {} }],
        ["bad-deliver-time", { deliverTime: "2026-12-06", path: "a/b", data: {} }],
        ["bad-deliver-time", { deliverTime: 123, path: "a/b", data: {} }],
        ["bad-invalid-after-time", { deliverTime: T, path: "a/b", data: {}, invalidAfterTime: "tomorrow" }],
        ["bad-target", { deliverTime: T, data: {} }],
        ["bad-target", { deliverTime: T, path: "a/b", collection: "c", data: {} }],
        ["bad-target", { deliverTime: T, path: "a", data: {} }],
        ["bad-target", { deliverTime: T, path: "a/b/c", data: {} }],
        ["bad-target", { deliverTime: T, path: "a//b/c", data: {} }],
        ["bad-target", { deliverTime: T, path: 42, data: {} }],
        ["bad-target", { deliverTime: T, path: "", data: {} }],
        ["bad-target", { deliverTime: T, collection: "a/b", data: {} }],
        ["bad-target", { deliverTime: T, collection: "", data: {} }],
        ["bad-op", { deliverTime: T, path: "a/b", op: "upsert", data: {} }],
        ["bad-op", { deliverTime: T, path: "a/b", op: 1, data: {} }],
        ["missing-data", { deliverTime: T, path: "a/b" }],
        ["missing-data", { deliverTime: T, path: "a/b", op: "update", data: null }],
        ["bad-data", { deliverTime: T, path: "a/b", data: [1, 2] }],
        ["bad-data", { deliverTime: T, path: "a/b", data: "text" }],
    ])("refuses with %s: %j", (expected, data) => {
        expect(code(data)).toBe(expected);
    });
});

describe("cleanPrefixes", () => {
    it("trims, strips slashes and drops empty entries", () => {
        expect(cleanPrefixes([" posts ", "/users/u1/", "", "  ", "*"])).toEqual(["posts", "users/u1", "*"]);
    });
});

describe("targetAllowed", () => {
    const queue = "scheduled_writes";
    it.each<[string, string[], boolean]>([
        ["posts/a", ["posts"], true],
        ["posts/a/comments/c", ["posts"], true],
        ["posts-private/a", ["posts"], false],
        ["users/u1/posts/p", ["users/u1"], true],
        ["users/u2/posts/p", ["users/u1"], false],
        ["posts/a", ["posts/a"], true],
        ["posts/ab", ["posts/a"], false],
        ["posts/a", [], false],
        ["anything/x", ["*"], true],
        ["scheduled_writes/x", ["*"], false],
        ["scheduled_writes/x/sub/y", ["scheduled_writes"], false],
        ["_fuego_kits_/x", ["*"], false],
        ["_fuego_kits_state/x", ["_fuego_kits_state"], false],
        ["other/x", ["posts", "other"], true],
    ])("%s with %j → %s", (path, prefixes, expected) => {
        expect(targetAllowed(path, prefixes, queue)).toBe(expected);
    });

    it("refuses a nested queue collection and the documents under it", () => {
        const nested = "tenants/t1/queue";
        expect(targetAllowed("tenants/t1/queue/q", ["tenants"], nested)).toBe(false);
        expect(targetAllowed("tenants/t1/queue/q/sub/s", ["*"], nested)).toBe(false);
        expect(targetAllowed("tenants/t1/posts/p", ["tenants"], nested)).toBe(true);
    });
});
