import archiver from "archiver";
import { HttpsError } from "firebase-functions/https";
import { describe, expect, it } from "vitest";
import type { Config } from "../src/config.js";
import { acceptAdminRequest, deleteExpired, type ExportDoc, ExportBusyError, requestExport, runExport, type StatusStore } from "../src/lib.js";
import { STALE_MS, taskId } from "../src/requests.js";
import type { ArchiveLike } from "../src/sink.js";
import { FakeFirestore, FakeStorage, memoryLog, unzip } from "./fakes.js";

const H = 3600_000;
const T0 = Date.UTC(2026, 11, 6, 12);

function config(over: Partial<Config> = {}): Config {
    return {
        firestorePaths: ["users/{UID}"],
        firestoreQueries: [],
        databaseInstance: "",
        databaseLocation: "us-central1",
        rtdbPaths: [],
        storagePaths: [],
        includeAuth: true,
        outputBucket: "",
        outputPrefix: "user-exports",
        zip: true,
        exportsCollection: "user_exports",
        retentionDays: 7,
        minIntervalHours: 24,
        ...over,
    };
}

class FakeStore implements StatusStore {
    readonly docs = new Map<string, Record<string, unknown>>();
    private next = 0;
    async createForUser(uid: string, decide: (existing: Array<ExportDoc & { id: string }>) => ExportDoc) {
        const existing = [...this.docs].filter(([, d]) => d.uid === uid).map(([id, d]) => ({ id, ...(d as unknown as ExportDoc) }));
        const doc = decide(existing);
        const id = `e${++this.next}`;
        this.docs.set(id, { ...doc });
        return id;
    }
    async update(id: string, decide: (cur: Record<string, unknown> | null) => Partial<ExportDoc> | null) {
        const change = decide(this.docs.has(id) ? { ...this.docs.get(id) } : null);
        if (!change) return false;
        this.docs.set(id, { ...this.docs.get(id), ...change });
        return true;
    }
    async set(id: string, fields: Record<string, unknown>) {
        const doc = { ...this.docs.get(id) };
        for (const [k, v] of Object.entries(fields)) {
            if (v === undefined) delete doc[k];
            else doc[k] = v;
        }
        this.docs.set(id, doc);
    }
    async expired(now: number, limit: number) {
        return [...this.docs]
            .filter(([, d]) => typeof d.expiresAt === "number" && d.expiresAt <= now)
            .slice(0, limit)
            .map(([id, d]) => ({ id, ...(d as unknown as ExportDoc) }));
    }
}

function setup(now = T0) {
    const store = new FakeStore();
    const enqueued: Array<{ data: unknown; id?: string }> = [];
    const { lines, log } = memoryLog();
    let clock = now;
    const deps = {
        store,
        queue: { enqueue: async (data: unknown, opts?: { id?: string }) => void enqueued.push({ data, id: opts?.id }) },
        log,
        now: () => clock,
    };
    return { store, enqueued, lines, deps, tick: (ms: number) => (clock += ms) };
}

function runDeps(base: ReturnType<typeof setup>, storage = new FakeStorage("app.appspot.com"), db = new FakeFirestore()) {
    return {
        store: base.store,
        log: base.deps.log,
        now: base.deps.now,
        output: storage.bucket(null),
        newArchive: () => archiver("zip") as unknown as ArchiveLike,
        firestore: () => db,
        documentId: "__name__",
        database: () => ({ ref: (p: string) => ({ get: async () => ({ val: () => (p === "scores/u1" ? 7 : null) }) }) }),
        storage: () => storage,
        auth: () => ({ getUser: async (uid: string) => ({ toJSON: () => ({ uid, passwordHash: "h", passwordSalt: "s", email: "a@b.c" }) }) }),
    };
}

describe("requestExport", () => {
    it("refuses an unauthenticated caller", async () => {
        const s = setup();
        await expect(requestExport(undefined, config(), s.deps)).rejects.toMatchObject({ code: "unauthenticated" });
        expect(s.store.docs.size).toBe(0);
    });

    it("creates a pending export of the caller and enqueues it under a stable task id", async () => {
        const s = setup();
        const r = await requestExport({ uid: "u1" }, config(), s.deps);
        expect(r).toEqual({ exportId: "e1", statusPath: "user_exports/e1" });
        expect(s.store.docs.get("e1")).toEqual({ uid: "u1", status: "pending", requestedBy: "user", createdAt: T0 });
        expect(s.enqueued).toEqual([{ data: { exportId: "e1" }, id: taskId("e1") }]);
    });

    it("allows one export at a time and MIN_INTERVAL_HOURS between them", async () => {
        const s = setup();
        await requestExport({ uid: "u1" }, config(), s.deps);
        await expect(requestExport({ uid: "u1" }, config(), s.deps)).rejects.toMatchObject({ code: "already-exists", details: { exportId: "e1" } });
        s.store.docs.get("e1")!.status = "done";
        s.tick(20 * H);
        const err = await requestExport({ uid: "u1" }, config(), s.deps).catch((e: HttpsError) => e);
        expect(err).toBeInstanceOf(HttpsError);
        expect(err).toMatchObject({ code: "resource-exhausted", details: { retryAfterSeconds: 4 * 3600 } });
        // Another user is not limited by u1's exports.
        await expect(requestExport({ uid: "u2" }, config(), s.deps)).resolves.toMatchObject({ exportId: "e2" });
        s.tick(4 * H);
        await expect(requestExport({ uid: "u1" }, config(), s.deps)).resolves.toMatchObject({ exportId: "e3" });
    });

    it("marks the export failed when it cannot be enqueued", async () => {
        const s = setup();
        s.deps.queue.enqueue = async () => Promise.reject(new Error("queue down"));
        await expect(requestExport({ uid: "u1" }, config(), s.deps)).rejects.toMatchObject({ code: "internal" });
        expect(s.store.docs.get("e1")).toMatchObject({ status: "error", error: "enqueue-failed" });
    });
});

describe("acceptAdminRequest", () => {
    it("starts an export for a document with a uid and no status, with no interval limit", async () => {
        const s = setup();
        s.store.docs.set("old", { uid: "u1", status: "done", requestedBy: "user", createdAt: T0 - H });
        s.store.docs.set("a1", { uid: "u1" });
        expect(await acceptAdminRequest("a1", { uid: "u1" }, s.deps)).toBe("started");
        expect(s.store.docs.get("a1")).toEqual({ uid: "u1", status: "pending", requestedBy: "admin", createdAt: T0 });
        expect(s.enqueued).toHaveLength(1);
        // Delivered again: already pending, nothing more.
        expect(await acceptAdminRequest("a1", { uid: "u1" }, s.deps)).toBe("ignored");
        expect(s.enqueued).toHaveLength(1);
    });

    it("ignores the kit's own documents", async () => {
        const s = setup();
        expect(await acceptAdminRequest("e1", { uid: "u1", status: "pending" }, s.deps)).toBe("ignored");
        expect(s.enqueued).toHaveLength(0);
    });

    it("refuses a request without a valid uid", async () => {
        const s = setup();
        s.store.docs.set("a1", { uid: "a/b" });
        expect(await acceptAdminRequest("a1", { uid: "a/b" }, s.deps)).toBe("refused");
        expect(s.store.docs.get("a1")).toMatchObject({ status: "error", error: "invalid-uid" });
        expect(s.enqueued).toHaveLength(0);
    });
});

describe("runExport", () => {
    it("goes pending → running → done and writes a zip with the manifest last", async () => {
        const s = setup();
        const storage = new FakeStorage("app.appspot.com");
        storage.bucket(null).objects.set("uploads/u1/a.txt", Buffer.from("hello"));
        const db = new FakeFirestore();
        db.docs.set("users/u1", { name: "Ada" });
        s.store.docs.set("e1", { uid: "u1", status: "pending", requestedBy: "user", createdAt: T0 });
        const statuses: unknown[] = [];
        const set = s.store.set.bind(s.store);
        const update = s.store.update.bind(s.store);
        s.store.update = async (id, decide) => {
            const r = await update(id, decide);
            statuses.push(s.store.docs.get(id)?.status);
            return r;
        };
        s.store.set = async (id, f) => {
            await set(id, f);
            statuses.push(s.store.docs.get(id)?.status);
        };
        const cfg = config({ rtdbPaths: ["scores/{UID}", "none/{UID}"], storagePaths: ["{DEFAULT}/uploads/{UID}"] });
        expect(await runExport({ exportId: "e1" }, cfg, runDeps(s, storage, db))).toBe("done");
        expect(statuses).toEqual(["running", "done"]);
        const doc = s.store.docs.get("e1")!;
        expect(doc).toMatchObject({ status: "done", bucket: "app.appspot.com", storagePath: "user-exports/u1/e1.zip", files: 5, startedAt: T0, finishedAt: T0, expiresAt: T0 + 7 * 24 * H, attempt: 1 });
        expect(doc.error).toBeUndefined();
        const entries = await unzip(storage.bucket(null).objects.get("user-exports/u1/e1.zip")!);
        expect([...entries.keys()]).toEqual(["auth.json", "firestore/users/u1.json", "database/scores/u1.json", "storage/app.appspot.com/uploads/u1/a.txt", "manifest.json"]);
        expect(JSON.parse(entries.get("auth.json")!.toString())).toEqual({ uid: "u1", email: "a@b.c" });
        const m = JSON.parse(entries.get("manifest.json")!.toString());
        expect(m).toMatchObject({ uid: "u1", exportId: "e1", createdAt: new Date(T0).toISOString(), sources: ["auth", "firestore", "database", "storage"] });
        expect(m.files.map((f: { path: string }) => f.path)).toEqual(["auth.json", "firestore/users/u1.json", "database/scores/u1.json", "storage/app.appspot.com/uploads/u1/a.txt"]);
        expect(m.notes).toEqual([{ source: "database", path: "none/u1", note: "missing" }]);
        expect(doc.bytes).toBe([...entries.values()].reduce((n, b) => n + b.length, 0));
    });

    it("writes a folder when ZIP is off", async () => {
        const s = setup();
        const storage = new FakeStorage("app.appspot.com");
        s.store.docs.set("e1", { uid: "u1", status: "pending", requestedBy: "user", createdAt: T0 });
        await runExport({ exportId: "e1" }, config({ zip: false, firestorePaths: [] }), runDeps(s, storage));
        expect(s.store.docs.get("e1")).toMatchObject({ status: "done", storagePath: "user-exports/u1/e1/", files: 2 });
        expect([...storage.bucket(null).objects.keys()].sort()).toEqual(["user-exports/u1/e1/auth.json", "user-exports/u1/e1/manifest.json"]);
    });

    it("on a failure stores a short code, keeps the partial output's path and never the data", async () => {
        const s = setup();
        s.store.docs.set("e1", { uid: "u1", status: "pending", requestedBy: "user", createdAt: T0 });
        const deps = runDeps(s);
        deps.firestore = () => ({ doc: () => ({ get: async () => Promise.reject(Object.assign(new Error("secret value in message"), { code: "permission-denied" })) }), collection: () => { throw new Error("no"); } });
        expect(await runExport({ exportId: "e1" }, config({ zip: false }), deps)).toBe("error");
        const doc = s.store.docs.get("e1")!;
        expect(doc).toMatchObject({ status: "error", error: "permission-denied", storagePath: "user-exports/u1/e1/", expiresAt: T0 + 7 * 24 * H });
        expect(JSON.stringify(doc)).not.toContain("secret");
    });

    it("leaves a finished export alone and throws while a fresh run is in progress", async () => {
        const s = setup();
        s.store.docs.set("done", { uid: "u1", status: "done", createdAt: T0 });
        expect(await runExport({ exportId: "done" }, config(), runDeps(s))).toBe("skipped");
        expect(await runExport({ exportId: "missing" }, config(), runDeps(s))).toBe("skipped");
        s.store.docs.set("e1", { uid: "u1", status: "running", createdAt: T0, startedAt: T0 - 60_000, attempt: 1 });
        await expect(runExport({ exportId: "e1" }, config(), runDeps(s))).rejects.toBeInstanceOf(ExportBusyError);
        expect(s.store.docs.get("e1")).toMatchObject({ status: "running", attempt: 1 });
    });

    it("takes over a running export older than 40 minutes", async () => {
        const s = setup();
        s.store.docs.set("e1", { uid: "u1", status: "running", createdAt: T0 - H, startedAt: T0 - STALE_MS - 1, attempt: 1 });
        expect(await runExport({ exportId: "e1" }, config(), runDeps(s))).toBe("done");
        expect(s.store.docs.get("e1")).toMatchObject({ status: "done", attempt: 2, startedAt: T0 });
    });

    it("marks an export with a bad uid failed without writing anything", async () => {
        const s = setup();
        const storage = new FakeStorage();
        s.store.docs.set("e1", { uid: "../x", status: "pending", createdAt: T0 });
        expect(await runExport({ exportId: "e1" }, config(), runDeps(s, storage))).toBe("skipped");
        expect(s.store.docs.get("e1")).toMatchObject({ status: "error", error: "invalid-uid" });
        expect(storage.bucket(null).objects.size).toBe(0);
    });
});

describe("deleteExpired", () => {
    it("deletes expired exports under OUTPUT_PREFIX and marks them expired", async () => {
        const s = setup();
        const storage = new FakeStorage("b");
        const b = storage.bucket("b");
        for (let i = 0; i < 1500; i++) b.objects.set(`user-exports/u1/e1/storage/f${i}`, Buffer.from("x"));
        b.objects.set("user-exports/u1/e10/keep.json", Buffer.from("x"));
        b.objects.set("user-exports/u2/e2.zip", Buffer.from("zip"));
        b.objects.set("elsewhere/e3.zip", Buffer.from("zip"));
        s.store.docs.set("e1", { uid: "u1", status: "done", bucket: "b", storagePath: "user-exports/u1/e1/", expiresAt: T0 - 1 });
        s.store.docs.set("e2", { uid: "u2", status: "error", bucket: "b", storagePath: "user-exports/u2/e2.zip", expiresAt: T0 });
        s.store.docs.set("e3", { uid: "u3", status: "done", bucket: "b", storagePath: "elsewhere/e3.zip", expiresAt: T0 });
        s.store.docs.set("e4", { uid: "u4", status: "done", bucket: "b", storagePath: "user-exports/../x/", expiresAt: T0 });
        s.store.docs.set("fresh", { uid: "u5", status: "done", bucket: "b", storagePath: "user-exports/u5/f.zip", expiresAt: T0 + 1 });
        const r = await deleteExpired(T0, config(), { store: s.store, bucket: (n) => storage.bucket(n), log: s.deps.log });
        expect(r).toEqual({ expired: 4, objects: 1501, failed: 0 });
        expect([...b.objects.keys()].sort()).toEqual(["elsewhere/e3.zip", "user-exports/u1/e10/keep.json"]);
        for (const id of ["e1", "e2", "e3", "e4"]) {
            expect(s.store.docs.get(id)?.status).toBe("expired");
            expect(s.store.docs.get(id)?.expiresAt).toBeUndefined();
        }
        expect(s.store.docs.get("fresh")?.status).toBe("done");
        // A second run finds nothing.
        expect(await deleteExpired(T0, config(), { store: s.store, bucket: (n) => storage.bucket(n), log: s.deps.log })).toEqual({ expired: 0, objects: 0, failed: 0 });
    });

    it("goes on past an export it cannot delete, and leaves it for the next run", async () => {
        const s = setup();
        const storage = new FakeStorage("b");
        storage.bucket("b").objects.set("user-exports/u1/e1.zip", Buffer.from("zip"));
        storage.bucket("b").objects.set("user-exports/u3/e3.zip", Buffer.from("zip"));
        s.store.docs.set("e1", { uid: "u1", status: "done", bucket: "b", storagePath: "user-exports/u1/e1.zip", expiresAt: T0 - 3 });
        s.store.docs.set("e2", { uid: "u2", status: "done", bucket: "gone", storagePath: "user-exports/u2/e2.zip", expiresAt: T0 - 2 });
        s.store.docs.set("e3", { uid: "u3", status: "done", bucket: "b", storagePath: "user-exports/u3/e3.zip", expiresAt: T0 - 1 });
        const bucket = (n: string) => {
            if (n === "gone") throw Object.assign(new Error("bucket not found"), { code: 404 });
            return storage.bucket(n);
        };
        const r = await deleteExpired(T0, config(), { store: s.store, bucket, log: s.deps.log });
        expect(r).toEqual({ expired: 2, objects: 2, failed: 1 });
        expect(s.store.docs.get("e1")?.status).toBe("expired");
        expect(s.store.docs.get("e3")?.status).toBe("expired");
        expect(s.store.docs.get("e2")).toMatchObject({ status: "done", expiresAt: T0 - 2 });
    });

    it("handles more than one batch in a run", async () => {
        const s = setup();
        for (let i = 0; i < 250; i++) s.store.docs.set(`e${i}`, { uid: "u", status: "done", expiresAt: T0 });
        const r = await deleteExpired(T0, config(), { store: s.store, bucket: () => new FakeStorage().bucket(null), log: s.deps.log });
        expect(r.expired).toBe(250);
    });
});
