// Opt-in emulator test (KIT_EMULATOR=1): runs deliverDue, the body of the
// scheduled function, in this process against the Firestore emulator (a
// scheduled function never fires by itself on the emulator). Checks what the
// in-memory fake cannot: the real query, transactions, field values and the
// error codes of the Admin SDK.
//
// Run with the emulator job (kits/README.md), or by hand on ports of your own:
//   firebase emulators:exec --config <a firebase.json with a firestore port> --project demo-fuego-kits \
//     --only firestore "KIT_EMULATOR=1 npm exec -w kits/firestore-scheduled-writes -- vitest run"
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { FieldValue, type Firestore, getFirestore, Timestamp } from "firebase-admin/firestore";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { kitLogger } from "../../../_common/src/log.js";
import type { Config } from "../../src/config.js";
import { type Db, deliverDue, type Deps } from "../../src/lib.js";

const HOST = process.env.FIRESTORE_EMULATOR_HOST;
const PROJECT = process.env.GCLOUD_PROJECT || "demo-fuego-kits";
const app = initializeApp({ projectId: PROJECT }, "scheduled-writes-emulator");
let db: Firestore;

const config = (over: Partial<Config> = {}): Config => ({
    queueCollection: "scheduled_writes",
    allowedPrefixes: ["posts"],
    batchSize: 4,
    afterDelivery: "keep",
    deliveredAtField: "publishedAt",
    leaseSeconds: 120,
    ...over,
});

const deps = (runId: string): Deps => ({
    db: db as unknown as Db,
    fields: { delete: () => FieldValue.delete(), serverTimestamp: () => FieldValue.serverTimestamp(), timestamp: (ms) => Timestamp.fromMillis(ms) },
    now: () => Date.now(),
    log: kitLogger({ kit: "firestore-scheduled-writes", instance: "emulator" }, { debug() {}, info() {}, warn() {}, error() {} } as never),
    runId,
});

const ago = (ms: number) => Timestamp.fromMillis(Date.now() - ms);
const queue = (id: string, data: Record<string, unknown>) => db.doc(`scheduled_writes/${id}`).set(data);
const read = async (path: string) => (await db.doc(path).get()).data();

beforeAll(() => {
    if (!HOST) throw new Error("FIRESTORE_EMULATOR_HOST is not set: run this test under firebase emulators:exec");
    db = getFirestore(app);
});

beforeEach(async () => {
    const res = await fetch(`http://${HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: "DELETE" });
    expect(res.ok).toBe(true);
});

afterAll(async () => {
    await deleteApp(app);
});

it("delivers due writes and marks expired, refused, bad and future ones", async () => {
    await db.doc("posts/existing").set({ title: "old" });
    await queue("due", { deliverTime: ago(5000), path: "posts/p1", data: { title: "Hello" } });
    await queue("merge", { deliverTime: ago(4000), path: "posts/existing", op: "merge", data: { body: "new" } });
    await queue("newDoc", { deliverTime: ago(3000), collection: "posts", op: "create", data: { title: "auto" } });
    await queue("future", { deliverTime: Timestamp.fromMillis(Date.now() + 3_600_000), path: "posts/later", data: {} });
    await queue("expired", { deliverTime: ago(2000), invalidAfterTime: ago(1000), path: "posts/offer", data: {} });
    await queue("refused", { deliverTime: ago(1500), path: "secret/x", data: { a: 1 } });
    await queue("missing", { deliverTime: ago(1400), path: "posts/none", op: "update", data: { a: 1 } });
    await queue("exists", { deliverTime: ago(1300), path: "posts/existing", op: "create", data: { a: 1 } });
    await queue("textTime", { deliverTime: "2020-01-01", path: "posts/text", data: {} });

    const result = await deliverDue(config(), deps("run-1"));
    expect(result).toEqual({ delivered: 3, expired: 1, errors: 3, retried: 0, skipped: 0 });

    const p1 = await read("posts/p1");
    expect(p1).toMatchObject({ title: "Hello" });
    expect(p1!.publishedAt).toBeInstanceOf(Timestamp);
    expect(await read("posts/existing")).toMatchObject({ title: "old", body: "new" });
    expect(await read("posts/newDoc")).toMatchObject({ title: "auto" });
    for (const path of ["posts/later", "posts/offer", "secret/x", "posts/none", "posts/text"]) expect(await read(path)).toBeUndefined();

    const due = await read("scheduled_writes/due");
    expect(due).toMatchObject({ state: "delivered" });
    expect(due!.deliverTime).toBeUndefined();
    expect(due!.leaseOwner).toBeUndefined();
    expect(due!.deliveredTime).toBeInstanceOf(Timestamp);
    expect(await read("scheduled_writes/expired")).toMatchObject({ state: "expired" });
    expect(await read("scheduled_writes/refused")).toMatchObject({ state: "error", error: "target-not-allowed" });
    expect(await read("scheduled_writes/missing")).toMatchObject({ state: "error", error: "not-found" });
    expect(await read("scheduled_writes/exists")).toMatchObject({ state: "error", error: "already-exists" });
    // Not a timestamp: the query never returns it, so it stays as written.
    expect(await read("scheduled_writes/textTime")).toEqual({ deliverTime: "2020-01-01", path: "posts/text", data: {} });
    const future = await read("scheduled_writes/future");
    expect(future!.state).toBeUndefined();
    expect(future!.deliverTime).toBeInstanceOf(Timestamp);

    // A second run finds nothing due.
    expect(await deliverDue(config(), deps("run-2"))).toEqual({ delivered: 0, expired: 0, errors: 0, retried: 0, skipped: 0 });
}, 60_000);

it("deletes delivered queue documents with AFTER_DELIVERY=delete", async () => {
    await queue("q", { deliverTime: ago(1000), path: "posts/p", op: "set", data: { a: 1 } });
    await deliverDue(config({ afterDelivery: "delete" }), deps("run-1"));
    expect(await read("scheduled_writes/q")).toBeUndefined();
    expect(await read("posts/p")).toMatchObject({ a: 1 });
});

it("marks a write Firestore refuses as invalid-write", async () => {
    await queue("q", { deliverTime: ago(1000), path: "posts/p", data: { a: 1 } });
    // A field name Firestore reserves: the commit fails with INVALID_ARGUMENT.
    const result = await deliverDue(config({ deliveredAtField: "__reserved__" }), deps("run-1"));
    expect(result.errors).toBe(1);
    expect(await read("scheduled_writes/q")).toMatchObject({ state: "error", error: "invalid-write" });
    expect(await read("posts/p")).toBeUndefined();
});

it("two overlapping runs deliver each write once", async () => {
    const n = 30;
    const batch = db.batch();
    for (let i = 0; i < n; i++) batch.set(db.doc(`scheduled_writes/q${String(i).padStart(2, "0")}`), { deliverTime: ago(10_000 - i), collection: "posts", op: "create", data: { i } });
    await batch.commit();
    const [a, b] = await Promise.all([deliverDue(config({ batchSize: 5 }), deps("run-a")), deliverDue(config({ batchSize: 5 }), deps("run-b"))]);
    expect(a.delivered + b.delivered).toBe(n);
    expect(a.errors + b.errors).toBe(0);
    expect((await db.collection("posts").get()).size).toBe(n);
    const states = (await db.collection("scheduled_writes").get()).docs.map((d) => d.get("state"));
    expect(states.every((s) => s === "delivered")).toBe(true);
}, 60_000);

it("refuses an update key the SDK rejects as a field path, without retrying it", async () => {
    await db.doc("posts/p").set({ a: 1 });
    // "a..b" is a valid map key in the stored queue document but not a field path for update().
    await queue("q", { deliverTime: ago(1000), path: "posts/p", op: "update", data: { "a..b": 2 } });
    const result = await deliverDue(config({ deliveredAtField: "" }), deps("run-1"));
    expect(result).toMatchObject({ errors: 1, retried: 0 });
    expect(await read("scheduled_writes/q")).toMatchObject({ state: "error", error: "invalid-write" });
    expect(await read("posts/p")).toEqual({ a: 1 });
});

it("the exported scheduled function delivers, reading its params from the environment", async () => {
    const env = { QUEUE_COLLECTION: "scheduled_writes", DATABASE: "(default)", ALLOWED_TARGET_PREFIXES: "posts,offers", BATCH_SIZE: "100", AFTER_DELIVERY: "keep", DELIVERED_AT_FIELD: "publishedAt", LEASE_SECONDS: "120", SCHEDULE: "every 1 minutes", GCLOUD_PROJECT: PROJECT };
    Object.assign(process.env, env);
    await queue("q", { deliverTime: ago(1000), path: "offers/o1", data: { on: true } });
    const kit = createRequire(import.meta.url)("../../lib/index.js") as { deliverWrites: { run(event: unknown): Promise<void> } };
    await kit.deliverWrites.run({ scheduleTime: new Date().toISOString() });
    expect(await read("offers/o1")).toMatchObject({ on: true });
    expect(await read("scheduled_writes/q")).toMatchObject({ state: "delivered" });
});

it("the README's queue rules compile and let a user queue writes to their own posts only", async () => {
    const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8");
    const block = readme.split("```").find((b) => b.includes("function ownPath"))!;
    const rules = `rules_version = '2';\nservice cloud.firestore {\n  match /databases/{database}/documents {\n${block}\n  }\n}\n`;
    const put = await fetch(`http://${HOST}/emulator/v1/projects/${PROJECT}:securityRules`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rules: { files: [{ name: "firestore.rules", content: rules }] } }),
    });
    expect(put.ok, await put.clone().text()).toBe(true);

    // An unsigned ID token, which the emulator accepts.
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const token = `${b64({ alg: "none", typ: "JWT" })}.${b64({ sub: "u1", user_id: "u1", aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`, iat: 1, exp: 9_999_999_999, auth_time: 1, firebase: { sign_in_provider: "password" } })}.`;
    const create = (id: string, path: string) =>
        fetch(`http://${HOST}/v1/projects/${PROJECT}/databases/(default)/documents/scheduled_writes?documentId=${id}`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
            body: JSON.stringify({ fields: { deliverTime: { timestampValue: new Date().toISOString() }, path: { stringValue: path }, data: { mapValue: { fields: {} } } } }),
        });
    expect((await create("own", "users/u1/posts/p1")).status).toBe(200);
    expect((await create("other", "users/u2/posts/p1")).status).toBe(403);
    expect((await create("deep", "users/u1/posts/p1/x/y")).status).toBe(403);
});
