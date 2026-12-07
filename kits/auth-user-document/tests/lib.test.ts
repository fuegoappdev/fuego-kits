import { describe, expect, it, vi } from "vitest";
import type { KitLogger } from "../../_common/src/log.js";
import type { PagePayload } from "../../_common/src/tasks.js";
import { configFromValues, parseExtraFields } from "../src/config.js";
import {
    backfillPage,
    type BackfillCursor,
    type DbLike,
    type DocRef,
    handleDeleted,
    type UserLike,
    userToDocument,
    writeUserDocument,
} from "../src/lib.js";

const ts = (d: Date) => ({ ts: d.toISOString() });

type Line = { level: string; message: string; fields?: unknown };

function memoryLog(): KitLogger & { lines: Line[] } {
    const lines: Line[] = [];
    const emit = (level: string) => (message: string, fields?: Record<string, unknown>) => {
        lines.push({ level, message, fields });
    };
    const log = {
        lines,
        debug: emit("debug"),
        info: emit("info"),
        warn: emit("warn"),
        error: emit("error"),
        with: () => log,
    };
    return log;
}

const fullUser: UserLike = {
    uid: "u1",
    email: "a@example.com",
    displayName: "Ada",
    photoURL: "https://x/p.png",
    phoneNumber: "+391234",
    emailVerified: true,
    providerData: [{ providerId: "password" }, { providerId: "google.com" }],
    metadata: { creationTime: "Sat, 05 Dec 2026 10:00:00 GMT" },
};

const ALL = ["email", "displayName", "photoURL", "phoneNumber", "emailVerified", "providerIds", "createdAt"] as const;

/** A Firestore fake keyed by document path, with the calls the kit makes. */
class FakeDb implements DbLike {
    docs = new Map<string, Record<string, unknown>>();
    calls: string[] = [];
    batches: number[] = [];
    doc(path: string): DocRef {
        return { path };
    }
    async create(ref: DocRef, data: Record<string, unknown>) {
        this.calls.push(`create ${ref.path}`);
        if (this.docs.has(ref.path)) {
            throw Object.assign(new Error("exists"), { code: 6 });
        }
        this.docs.set(ref.path, { ...data });
    }
    async delete(ref: DocRef) {
        this.calls.push(`delete ${ref.path}`);
        this.docs.delete(ref.path);
    }
    async runTransaction<T>(fn: Parameters<DbLike["runTransaction"]>[0]): Promise<T> {
        this.calls.push("transaction");
        return (await fn({
            get: async (ref: DocRef) => {
                const d = this.docs.get(ref.path);
                return { exists: d !== undefined, data: () => (d ? { ...d } : undefined) };
            },
            update: (ref: DocRef, data: Record<string, unknown>) => {
                this.calls.push(`update ${ref.path} ${Object.keys(data).sort().join(",")}`);
                this.docs.set(ref.path, { ...this.docs.get(ref.path), ...data });
            },
        })) as T;
    }
    async getAll(refs: DocRef[]) {
        this.calls.push(`getAll ${refs.length}`);
        return refs.map((r) => ({ exists: this.docs.has(r.path) }));
    }
    async createAll(writes: { ref: DocRef; data: Record<string, unknown> }[]) {
        this.batches.push(writes.length);
        if (writes.some((w) => this.docs.has(w.ref.path))) {
            throw Object.assign(new Error("exists"), { code: 6 });
        }
        for (const w of writes) {
            this.docs.set(w.ref.path, { ...w.data });
        }
    }
}

describe("config", () => {
    it("parses EXTRA_FIELDS and refuses non-objects and reserved keys", () => {
        expect(parseExtraFields("")).toEqual({});
        expect(parseExtraFields("  ")).toEqual({});
        expect(parseExtraFields('{"role":"user","plan":{"tier":1}}')).toEqual({ role: "user", plan: { tier: 1 } });
        expect(() => parseExtraFields("[1]")).toThrow(/JSON object/);
        expect(() => parseExtraFields("nope")).toThrow(/JSON object/);
        expect(() => parseExtraFields("null")).toThrow(/JSON object/);
        expect(() => parseExtraFields('{"uid":"x"}')).toThrow(/reserved/);
    });

    it("falls back to the defaults for unknown choices", () => {
        const c = configFromValues({
            usersCollection: " users ",
            fields: ["email", "bogus", " createdAt "],
            extraFields: "",
            onExisting: "weird",
            onDelete: "nope",
            backfill: false,
        });
        expect(c).toEqual({
            usersCollection: "users",
            fields: ["email", "createdAt"],
            extraFields: {},
            onExisting: "merge-missing",
            onDelete: "keep",
            backfill: false,
        });
    });

    it("refuses a path that is not a collection", () => {
        const base = { fields: [], extraFields: "", onExisting: "skip", onDelete: "keep", backfill: false };
        expect(() => configFromValues({ ...base, usersCollection: "users/x" })).toThrow(/collection/);
        expect(() => configFromValues({ ...base, usersCollection: "" })).toThrow(/collection/);
        expect(configFromValues({ ...base, usersCollection: "tenants/t1/users" }).usersCollection).toBe("tenants/t1/users");
    });
});

describe("userToDocument", () => {
    it("maps each FIELDS option", () => {
        expect(userToDocument(fullUser, { fields: [...ALL], extraFields: {} }, ts)).toEqual({
            uid: "u1",
            email: "a@example.com",
            displayName: "Ada",
            photoURL: "https://x/p.png",
            phoneNumber: "+391234",
            emailVerified: true,
            providerIds: ["password", "google.com"],
            createdAt: { ts: "2026-12-05T10:00:00.000Z" },
        });
    });

    it("writes only the selected fields", () => {
        expect(userToDocument(fullUser, { fields: ["email"], extraFields: {} }, ts)).toEqual({ uid: "u1", email: "a@example.com" });
    });

    it("leaves absent values out, never null, and gives [] for an anonymous user", () => {
        const anon: UserLike = { uid: "a1", emailVerified: false, providerData: [], metadata: {} };
        expect(userToDocument(anon, { fields: [...ALL], extraFields: {} }, ts)).toEqual({ uid: "a1", emailVerified: false, providerIds: [] });
        const nulls: UserLike = { uid: "a2", email: null, displayName: undefined, metadata: { creationTime: "garbage" } };
        expect(userToDocument(nulls, { fields: [...ALL], extraFields: {} }, ts)).toEqual({ uid: "a2", providerIds: [] });
    });

    it("merges EXTRA_FIELDS under the user's own fields", () => {
        const doc = userToDocument(fullUser, { fields: ["email"], extraFields: { role: "user", email: "ignored" } }, ts);
        expect(doc).toEqual({ uid: "u1", role: "user", email: "a@example.com" });
    });
});

describe("writeUserDocument", () => {
    const data = { uid: "u1", email: "a@example.com", role: "user" };

    it("creates a missing document", async () => {
        const db = new FakeDb();
        expect(await writeUserDocument(db, "users/u1", data, "merge-missing")).toBe("created");
        expect(db.docs.get("users/u1")).toEqual(data);
    });

    it("leaves an existing document alone with skip", async () => {
        const db = new FakeDb();
        db.docs.set("users/u1", { role: "admin" });
        expect(await writeUserDocument(db, "users/u1", data, "skip")).toBe("existing");
        expect(db.docs.get("users/u1")).toEqual({ role: "admin" });
        expect(db.calls).not.toContain("transaction");
    });

    it("adds only the missing fields with merge-missing: the client's values win", async () => {
        const db = new FakeDb();
        db.docs.set("users/u1", { role: "admin", nickname: "ada" });
        expect(await writeUserDocument(db, "users/u1", data, "merge-missing")).toBe("merged");
        expect(db.docs.get("users/u1")).toEqual({ role: "admin", nickname: "ada", uid: "u1", email: "a@example.com" });
    });

    it("gives the same result when delivered twice", async () => {
        const db = new FakeDb();
        await writeUserDocument(db, "users/u1", data, "merge-missing");
        const first = structuredClone(db.docs.get("users/u1"));
        expect(await writeUserDocument(db, "users/u1", data, "merge-missing")).toBe("existing");
        expect(db.docs.get("users/u1")).toEqual(first);
        expect(db.calls.filter((c) => c.startsWith("update"))).toEqual([]);
    });

    it("reads ALREADY_EXISTS in its string form too", async () => {
        const db = new FakeDb();
        db.create = async () => {
            throw Object.assign(new Error("exists"), { code: "already-exists" });
        };
        expect(await writeUserDocument(db, "users/u1", data, "skip")).toBe("existing");
    });

    it("rethrows other errors", async () => {
        const db = new FakeDb();
        db.create = async () => {
            throw Object.assign(new Error("boom"), { code: 14 });
        };
        await expect(writeUserDocument(db, "users/u1", data, "skip")).rejects.toThrow("boom");
    });
});

describe("handleDeleted", () => {
    const marker = { marker: true };

    it("keep does nothing", async () => {
        const db = new FakeDb();
        db.docs.set("users/u1", { a: 1 });
        expect(await handleDeleted(db, "users/u1", "keep", marker)).toBe("kept");
        expect(db.calls).toEqual([]);
    });

    it("delete deletes, and a second delivery is harmless", async () => {
        const db = new FakeDb();
        db.docs.set("users/u1", { a: 1 });
        expect(await handleDeleted(db, "users/u1", "delete", marker)).toBe("deleted");
        expect(await handleDeleted(db, "users/u1", "delete", marker)).toBe("deleted");
        expect(db.docs.has("users/u1")).toBe(false);
    });

    it("mark sets deletedAt only when the document exists, and only once", async () => {
        const db = new FakeDb();
        expect(await handleDeleted(db, "users/u1", "mark", marker)).toBe("missing");
        expect(db.docs.has("users/u1")).toBe(false);
        db.docs.set("users/u1", { a: 1 });
        expect(await handleDeleted(db, "users/u1", "mark", marker)).toBe("marked");
        expect(db.docs.get("users/u1")).toEqual({ a: 1, deletedAt: marker });
        expect(await handleDeleted(db, "users/u1", "mark", { other: 1 })).toBe("marked");
        expect(db.docs.get("users/u1")).toEqual({ a: 1, deletedAt: marker });
    });
});

describe("backfillPage", () => {
    function users(n: number, from = 0): UserLike[] {
        return Array.from({ length: n }, (_, i) => ({ uid: `u${from + i}`, email: `u${from + i}@x`, metadata: {} }));
    }

    function setup(pages: UserLike[][]) {
        const db = new FakeDb();
        const listed: (string | undefined)[] = [];
        const auth = {
            listUsers: vi.fn(async (max: number, token?: string) => {
                expect(max).toBe(1000);
                listed.push(token);
                const i = token ? Number(token) : 0;
                return { users: pages[i] ?? [], pageToken: i + 1 < pages.length ? String(i + 1) : undefined };
            }),
        };
        const queue = { enqueue: vi.fn(async () => {}) };
        const log = memoryLog();
        const config = configFromValues({
            usersCollection: "users",
            fields: ["email"],
            extraFields: '{"role":"user"}',
            onExisting: "merge-missing",
            onDelete: "keep",
            backfill: true,
        });
        return { db, queue, log, listed, config, deps: { db, auth, queue, log, timestamp: ts } };
    }

    const first: PagePayload<BackfillCursor> = { runId: "r1", page: 0, cursor: null };

    it("writes the missing documents of one page in batches of 500 and enqueues the next page", async () => {
        const s = setup([users(1000), users(3, 1000)]);
        s.db.docs.set("users/u5", { role: "admin" });
        expect(await backfillPage(s.config, first, s.deps)).toEqual({ listed: 1000, existing: 1, created: 999 });
        expect(s.db.calls.filter((c) => c.startsWith("getAll"))).toEqual(["getAll 1000"]);
        expect(s.db.batches).toEqual([500, 499]);
        expect(s.db.docs.get("users/u5")).toEqual({ role: "admin" });
        expect(s.db.docs.get("users/u0")).toEqual({ uid: "u0", role: "user", email: "u0@x" });
        expect(s.queue.enqueue).toHaveBeenCalledWith(
            { runId: "r1", page: 1, cursor: { pageToken: "1", listed: 1000, existing: 1, created: 999 } },
            { id: "r1-p1" },
        );
    });

    it("logs the totals on the last page and enqueues nothing", async () => {
        const s = setup([users(1000), users(3, 1000)]);
        const page: PagePayload<BackfillCursor> = { runId: "r1", page: 1, cursor: { pageToken: "1", listed: 1000, existing: 1, created: 999 } };
        expect(await backfillPage(s.config, page, s.deps)).toEqual({ listed: 3, existing: 0, created: 3 });
        expect(s.listed).toEqual(["1"]);
        expect(s.queue.enqueue).not.toHaveBeenCalled();
        expect(s.log.lines.find((l) => l.message === "backfill done")?.fields).toEqual({ listed: 1003, existing: 1, created: 1002, pages: 2 });
    });

    it("writes nothing new when a page runs twice", async () => {
        const s = setup([users(10)]);
        await backfillPage(s.config, first, s.deps);
        const before = new Map(s.db.docs);
        expect(await backfillPage(s.config, first, s.deps)).toEqual({ listed: 10, existing: 10, created: 0 });
        expect(s.db.batches).toEqual([10]);
        expect(s.db.docs).toEqual(before);
    });

    it("falls back to one by one when a batch meets a document created meanwhile", async () => {
        const s = setup([users(3)]);
        const original = s.db.getAll.bind(s.db);
        s.db.getAll = async (refs) => {
            const r = await original(refs);
            s.db.docs.set("users/u1", { role: "admin" }); // a client wins the race
            return r;
        };
        expect(await backfillPage(s.config, first, s.deps)).toEqual({ listed: 3, existing: 1, created: 2 });
        expect(s.db.docs.get("users/u1")).toEqual({ role: "admin", uid: "u1", email: "u1@x" });
    });
});
