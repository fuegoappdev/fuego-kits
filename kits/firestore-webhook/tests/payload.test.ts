import { describe, expect, it } from "vitest";
import { buildJsonBody, changeTypeOf, MAX_BODY_BYTES, type Change } from "../src/payload.js";

class Timestamp {
    constructor(readonly seconds: number, readonly nanoseconds = 0) {}
    toDate() {
        return new Date(this.seconds * 1000);
    }
}
class GeoPoint {
    constructor(readonly latitude: number, readonly longitude: number) {}
    isEqual() {
        return false;
    }
}
const ref = { path: "users/alice", firestore: {}, collection: () => null };

function change(before: Record<string, unknown> | undefined, after: Record<string, unknown> | undefined): Change {
    return {
        id: "evt-1",
        time: "2026-12-06T10:00:00.000Z",
        project: "demo-p",
        database: "(default)",
        document: "users/u1/orders/o1",
        params: { uid: "u1", documentId: "o1" },
        before,
        after,
    };
}

describe("changeTypeOf", () => {
    it("tells created, updated and deleted apart", () => {
        expect(changeTypeOf(undefined, {})).toBe("created");
        expect(changeTypeOf({}, {})).toBe("updated");
        expect(changeTypeOf({}, undefined)).toBe("deleted");
        expect(changeTypeOf(undefined, undefined)).toBeNull();
    });
});

describe("buildJsonBody", () => {
    it("sends a created document without before", () => {
        const body = JSON.parse(buildJsonBody(change(undefined, { a: 1 }), { includeBefore: true }));
        expect(body).toEqual({
            id: "evt-1",
            type: "created",
            time: "2026-12-06T10:00:00.000Z",
            project: "demo-p",
            database: "(default)",
            document: "users/u1/orders/o1",
            params: { uid: "u1", documentId: "o1" },
            after: { a: 1 },
            changedFields: ["a"],
        });
    });
    it("sends an update with before only when asked", () => {
        const c = change({ a: 1, m: { x: 1 } }, { a: 1, m: { x: 2 } });
        const withBefore = JSON.parse(buildJsonBody(c, { includeBefore: true }));
        expect(withBefore.type).toBe("updated");
        expect(withBefore.before).toEqual({ a: 1, m: { x: 1 } });
        expect(withBefore.changedFields).toEqual(["m.x"]);
        expect("before" in JSON.parse(buildJsonBody(c, { includeBefore: false }))).toBe(false);
    });
    it("sends a deleted document with after null", () => {
        const body = JSON.parse(buildJsonBody(change({ a: 1 }, undefined), { includeBefore: true }));
        expect(body.type).toBe("deleted");
        expect(body.after).toBeNull();
        expect(body.before).toEqual({ a: 1 });
    });
    it("writes every Firestore type in its plain JSON form", () => {
        const after = {
            t: new Timestamp(1765015200, 123_000_000),
            r: ref,
            g: new GeoPoint(45.5, 9.2),
            b: Buffer.from("hi"),
            n: Number.NaN,
            arr: [1, "x", null],
            map: { nested: true },
        };
        const body = JSON.parse(buildJsonBody(change(undefined, after), { includeBefore: false }));
        expect(body.after).toEqual({
            t: "2025-12-06T10:00:00.123Z",
            r: "users/alice",
            g: { latitude: 45.5, longitude: 9.2 },
            b: "aGk=",
            n: "NaN",
            arr: [1, "x", null],
            map: { nested: true },
        });
    });
    it("drops the documents of a body over the limit and says so", () => {
        const big = "x".repeat(MAX_BODY_BYTES);
        const body = JSON.parse(buildJsonBody(change({ big: "y" }, { big }), { includeBefore: true }));
        expect(body).toMatchObject({ type: "updated", document: "users/u1/orders/o1", after: null, before: null, truncated: true });
        expect(body.changedFields).toEqual(["big"]);
    });
});
