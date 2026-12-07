import { describe, expect, it } from "vitest";
import { kitLogger } from "../../_common/src/log.js";
import type { Config } from "../src/config.js";
import { deliverDue, type Deps } from "../src/lib.js";
import { FakeFirestore, FirestoreError, ts } from "./fakeFirestore.js";

const NOW = 1_000_000;
const config = (over: Partial<Config> = {}): Config => ({
    queueCollection: "queue",
    allowedPrefixes: ["posts"],
    batchSize: 100,
    afterDelivery: "keep",
    deliveredAtField: "",
    leaseSeconds: 120,
    ...over,
});

function setup(over: Partial<Deps> = {}) {
    let clock = NOW;
    const db = new FakeFirestore(() => clock);
    const lines: Array<{ level: string; message: string; fields: unknown }> = [];
    const sink = Object.fromEntries(
        (["debug", "info", "warn", "error"] as const).map((level) => [level, (message: string, fields: unknown) => lines.push({ level, message, fields })]),
    ) as never;
    const deps: Deps = {
        db,
        fields: db.fields,
        now: () => clock,
        log: kitLogger({ kit: "firestore-scheduled-writes", instance: "test" }, sink),
        runId: "run-1",
        ...over,
    };
    return { db, deps, lines, advance: (ms: number) => (clock += ms) };
}

const queue = (db: FakeFirestore, id: string, data: Record<string, unknown>) => db.docs.set(`queue/${id}`, { deliverTime: ts(NOW - 1000), ...data });
const ms = (v: unknown) => (v as { toMillis(): number }).toMillis();

describe("deliverDue", () => {
    it("delivers a due set and marks the queue document", async () => {
        const { db, deps } = setup();
        queue(db, "q1", { path: "posts/p1", data: { title: "Hi" } });
        const result = await deliverDue(config(), deps);
        expect(result).toMatchObject({ delivered: 1, expired: 0, errors: 0, retried: 0 });
        expect(db.docs.get("posts/p1")).toEqual({ title: "Hi" });
        const q = db.docs.get("queue/q1")!;
        expect(q.state).toBe("delivered");
        expect(q.deliverTime).toBeUndefined();
        expect(ms(q.deliveredTime)).toBe(NOW);
        expect(q.leaseUntil).toBeUndefined();
        expect(q.leaseOwner).toBeUndefined();
    });

    it("leaves documents not yet due alone", async () => {
        const { db, deps } = setup();
        queue(db, "later", { deliverTime: ts(NOW + 60_000), path: "posts/p1", data: {} });
        expect((await deliverDue(config(), deps)).delivered).toBe(0);
        expect(db.docs.has("posts/p1")).toBe(false);
        expect(db.docs.get("queue/later")!.state).toBeUndefined();
    });

    it("delivers oldest first, BATCH_SIZE at a time, and goes on to the next page", async () => {
        const { db, deps } = setup();
        const order: string[] = [];
        db.onWrite = (p) => order.push(p);
        for (let i = 0; i < 5; i++) queue(db, `q${i}`, { deliverTime: ts(NOW - 100 * (5 - i)), path: `posts/p${i}`, data: { i } });
        const result = await deliverDue(config({ batchSize: 2 }), deps);
        expect(result.delivered).toBe(5);
        expect(order).toEqual(["posts/p0", "posts/p1", "posts/p2", "posts/p3", "posts/p4"]);
        expect(db.queries).toBe(3);
    });

    it.each<[string, Record<string, unknown>, Record<string, unknown> | undefined]>([
        ["merge", { op: "merge", data: { b: 2 } }, { a: 1, b: 2 }],
        ["update", { op: "update", data: { a: 5 } }, { a: 5 }],
        ["delete", { op: "delete" }, undefined],
        ["set", { data: { b: 2 } }, { b: 2 }],
    ])("performs %s on an existing target", async (_op, fields, expected) => {
        const { db, deps } = setup();
        db.docs.set("posts/p1", { a: 1 });
        queue(db, "q1", { path: "posts/p1", ...fields });
        expect((await deliverDue(config(), deps)).delivered).toBe(1);
        expect(db.docs.get("posts/p1")).toEqual(expected);
    });

    it("creates a document in a collection under the queue document's id", async () => {
        const { db, deps } = setup();
        queue(db, "abc", { collection: "posts", op: "create", data: { x: 1 } });
        expect((await deliverDue(config(), deps)).delivered).toBe(1);
        expect(db.docs.get("posts/abc")).toEqual({ x: 1 });
    });

    it("stamps DELIVERED_AT_FIELD on the target with the server time, not on a delete", async () => {
        const { db, deps } = setup();
        db.docs.set("posts/gone", { a: 1 });
        queue(db, "q1", { path: "posts/p1", data: { a: 1 } });
        queue(db, "q2", { path: "posts/gone", op: "delete" });
        await deliverDue(config({ deliveredAtField: "publishedAt" }), deps);
        expect(ms(db.docs.get("posts/p1")!.publishedAt)).toBe(NOW);
        expect(db.docs.has("posts/gone")).toBe(false);
    });

    it("deletes the queue document after delivery with AFTER_DELIVERY=delete, and keeps the others", async () => {
        const { db, deps } = setup();
        queue(db, "ok", { path: "posts/p1", data: {} });
        queue(db, "bad", { path: "secret/p1", data: {} });
        await deliverDue(config({ afterDelivery: "delete" }), deps);
        expect(db.docs.has("queue/ok")).toBe(false);
        expect(db.docs.get("queue/bad")!.state).toBe("error");
    });

    it("expires a write whose invalidAfterTime passed, without writing", async () => {
        const { db, deps } = setup();
        queue(db, "q1", { path: "posts/p1", data: {}, invalidAfterTime: ts(NOW - 1) });
        expect((await deliverDue(config(), deps)).expired).toBe(1);
        expect(db.docs.has("posts/p1")).toBe(false);
        const q = db.docs.get("queue/q1")!;
        expect(q.state).toBe("expired");
        expect(q.deliverTime).toBeUndefined();
        expect(ms(q.deliveredTime)).toBe(NOW);
    });

    it("delivers a write whose invalidAfterTime has not passed", async () => {
        const { db, deps } = setup();
        queue(db, "q1", { path: "posts/p1", data: {}, invalidAfterTime: ts(NOW + 1) });
        expect((await deliverDue(config(), deps)).delivered).toBe(1);
    });

    it.each<[string, Record<string, unknown>, Record<string, unknown> | undefined]>([
        ["target-not-allowed", { path: "posts-private/p1", data: {} }, undefined],
        ["target-not-allowed", { path: "queue/other", data: {} }, undefined],
        ["bad-op", { path: "posts/p1", op: "upsert", data: {} }, undefined],
        ["missing-data", { path: "posts/p1" }, undefined],
        ["bad-target", { path: "posts", data: {} }, undefined],
        ["not-found", { path: "posts/p1", op: "update", data: { a: 1 } }, undefined],
        ["already-exists", { path: "posts/p1", op: "create", data: { a: 2 } }, { a: 1 }],
    ])("marks %s as an error and removes deliverTime", async (code, fields, existing) => {
        const { db, deps } = setup();
        if (existing) db.docs.set("posts/p1", existing);
        queue(db, "q1", fields);
        expect((await deliverDue(config(), deps)).errors).toBe(1);
        const q = db.docs.get("queue/q1")!;
        expect(q).toMatchObject({ state: "error", error: code });
        expect(q.deliverTime).toBeUndefined();
        expect(db.docs.get("posts/p1")).toEqual(existing);
    });

    it("marks a write Firestore refuses as invalid (INVALID_ARGUMENT) as an error", async () => {
        const { db, deps } = setup();
        db.onWrite = () => {
            throw new FirestoreError(3, "too big");
        };
        queue(db, "q1", { path: "posts/p1", data: {} });
        expect((await deliverDue(config(), deps)).errors).toBe(1);
        expect(db.docs.get("queue/q1")).toMatchObject({ state: "error", error: "invalid-write" });
    });

    it("marks a write the SDK refuses with no error code as invalid, never retried", async () => {
        const { db, deps } = setup();
        db.onWrite = () => {
            throw new Error("Value for argument \"data\" is not a valid Firestore document.");
        };
        queue(db, "q1", { path: "posts/p1", data: {} });
        expect((await deliverDue(config(), deps)).errors).toBe(1);
        expect(db.docs.get("queue/q1")).toMatchObject({ state: "error", error: "invalid-write" });
    });

    it("goes on with the other documents when a claim fails", async () => {
        const { db, deps } = setup();
        for (let i = 0; i < 4; i++) queue(db, `q${i}`, { path: `posts/p${i}`, data: {} });
        db.onTransaction = (n) => {
            if (n === 1) throw new FirestoreError(14, "unavailable");
        };
        const result = await deliverDue(config({ batchSize: 2 }), deps);
        expect(result).toMatchObject({ delivered: 3, retried: 1 });
        expect(db.docs.has("posts/p0")).toBe(false);
        expect(db.docs.get("queue/q0")!.state).toBeUndefined();
    });

    it("leaves a transient failure due, with a lease that lapses for the next run", async () => {
        const { db, deps, advance } = setup();
        let fail = true;
        db.onWrite = () => {
            if (fail) throw new FirestoreError(14, "unavailable");
        };
        queue(db, "q1", { path: "posts/p1", data: { a: 1 } });
        expect((await deliverDue(config(), deps)).retried).toBe(1);
        const q = db.docs.get("queue/q1")!;
        expect(q.state).toBeUndefined();
        expect(ms(q.deliverTime)).toBe(NOW - 1000);
        expect(ms(q.leaseUntil)).toBe(NOW + 120_000);

        // A run inside the lease skips it; one after the lease takes it.
        fail = false;
        advance(60_000);
        expect((await deliverDue(config(), { ...deps, runId: "run-2" })).delivered).toBe(0);
        advance(61_000);
        expect((await deliverDue(config(), { ...deps, runId: "run-3" })).delivered).toBe(1);
        expect(db.docs.get("posts/p1")).toEqual({ a: 1 });
    });

    it("skips a document another run holds a live lease on", async () => {
        const { db, deps } = setup();
        queue(db, "q1", { path: "posts/p1", data: {}, leaseUntil: ts(NOW + 5_000), leaseOwner: "other" });
        expect(await deliverDue(config(), deps)).toMatchObject({ delivered: 0, skipped: 1 });
        expect(db.docs.has("posts/p1")).toBe(false);
    });

    it("does not deliver when its lease was taken over between the claim and the write", async () => {
        const { db, deps } = setup();
        queue(db, "q1", { path: "posts/p1", data: {} });
        // Transaction 1 is the claim; before transaction 2 (the delivery) another run takes the document.
        db.onTransaction = (n) => {
            if (n === 2) db.docs.set("queue/q1", { ...db.docs.get("queue/q1")!, leaseOwner: "other" });
        };
        expect(await deliverDue(config(), deps)).toMatchObject({ delivered: 0, skipped: 1 });
        expect(db.docs.has("posts/p1")).toBe(false);
    });

    it("two overlapping runs deliver each document once", async () => {
        const { db, deps } = setup();
        const writes: string[] = [];
        db.onWrite = (p) => writes.push(p);
        for (let i = 0; i < 20; i++) queue(db, `q${String(i).padStart(2, "0")}`, { path: `posts/p${i}`, data: { i } });
        const [a, b] = await Promise.all([deliverDue(config({ batchSize: 3 }), deps), deliverDue(config({ batchSize: 3 }), { ...deps, runId: "run-2" })]);
        expect(a.delivered + b.delivered).toBe(20);
        expect(writes.length).toBe(20);
        expect(new Set(writes).size).toBe(20);
    });

    it("stops starting new pages after the time budget, and the next run goes on", async () => {
        const { db, deps, advance } = setup();
        for (let i = 0; i < 6; i++) queue(db, `q${i}`, { path: `posts/p${i}`, data: {} });
        db.onTransaction = () => advance(10_000);
        const first = await deliverDue(config({ batchSize: 2 }), deps);
        expect(first.delivered).toBeLessThan(6);
        expect(first.delivered).toBeGreaterThan(0);
        const second = await deliverDue(config({ batchSize: 2 }), { ...deps, runId: "run-2" });
        expect(first.delivered + second.delivered).toBe(6);
    });

    it("refuses to run with no allowed prefixes", async () => {
        const { db, deps, lines } = setup();
        queue(db, "q1", { path: "posts/p1", data: {} });
        await expect(deliverDue(config({ allowedPrefixes: [] }), deps)).rejects.toThrow(/ALLOWED_TARGET_PREFIXES/);
        expect(db.docs.has("posts/p1")).toBe(false);
        expect(lines.some((l) => l.level === "error")).toBe(true);
    });

    it("logs no document content", async () => {
        const { db, deps, lines } = setup();
        queue(db, "q1", { path: "posts/p1", data: { secret: "s3cr3t" } });
        await deliverDue(config(), deps);
        expect(JSON.stringify(lines)).not.toContain("s3cr3t");
    });
});
