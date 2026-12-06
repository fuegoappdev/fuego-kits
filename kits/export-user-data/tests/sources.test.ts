import { describe, expect, it } from "vitest";
import { FolderSink } from "../src/sink.js";
import { exportAuth } from "../src/sources/auth.js";
import { exportDatabase } from "../src/sources/database.js";
import { exportFirestore } from "../src/sources/firestore.js";
import { exportStorage } from "../src/sources/storage.js";
import type { SourceContext } from "../src/sources/types.js";
import { FakeBucket, FakeFirestore, FakeStorage } from "./fakes.js";

function context(uid = "u1") {
    const out = new FakeBucket("out");
    const ctx: SourceContext = { uid, sink: new FolderSink(out, "x/u1/e1"), notes: [] };
    const read = (name: string) => out.objects.get(`x/u1/e1/${name}`)?.toString();
    return { out, ctx, read };
}

describe("firestore", () => {
    it("writes a document as JSON and a collection as NDJSON, values as plain JSON", async () => {
        const db = new FakeFirestore();
        db.docs.set("users/u1", { name: "Ada", at: { seconds: 0, nanoseconds: 0, toDate: () => new Date(0) } });
        db.docs.set("users/u1/orders/o1", { total: 3 });
        db.docs.set("users/u1/orders/o2", { total: 4 });
        db.docs.set("users/u1/orders/o1/items/i1", { sku: "x" });
        db.docs.set("users/u2/orders/o9", { total: 9 });
        const { ctx, read } = context();
        await exportFirestore(ctx, { paths: ["users/{UID}", "users/{UID}/orders"], queries: [] }, db, "__name__");
        expect(JSON.parse(read("firestore/users/u1.json")!)).toEqual({ path: "users/u1", data: { name: "Ada", at: "1970-01-01T00:00:00.000Z" } });
        expect(read("firestore/users/u1/orders.ndjson")!.trim().split("\n").map((l) => JSON.parse(l))).toEqual([
            { path: "users/u1/orders/o1", data: { total: 3 } },
            { path: "users/u1/orders/o2", data: { total: 4 } },
        ]);
        expect(ctx.notes).toEqual([]);
    });

    it("pages a collection by 500", async () => {
        const db = new FakeFirestore();
        for (let i = 0; i < 1201; i++) db.docs.set(`logs/u1/rows/${String(i).padStart(5, "0")}`, { i });
        const { ctx, read } = context();
        await exportFirestore(ctx, { paths: ["logs/{UID}/rows"], queries: [] }, db, "__name__");
        const lines = read("firestore/logs/u1/rows.ndjson")!.trim().split("\n");
        expect(lines).toHaveLength(1201);
        expect(JSON.parse(lines[1200]!).data.i).toBe(1200);
        expect(db.queries).toBe(3);
    });

    it("runs collection:field queries for the uid", async () => {
        const db = new FakeFirestore();
        db.docs.set("orders/a", { userId: "u1" });
        db.docs.set("orders/b", { userId: "u2" });
        db.docs.set("orders/c", { owner: { uid: "u1" } });
        const { ctx, read } = context();
        await exportFirestore(ctx, { paths: [], queries: ["orders:userId", "orders:owner.uid"] }, db, "__name__");
        expect(read("firestore/orders.where-userId.ndjson")).toBe(`${JSON.stringify({ path: "orders/a", data: { userId: "u1" } })}\n`);
        expect(read("firestore/orders.where-owner.uid.ndjson")).toContain("orders/c");
    });

    it("notes a missing document and an empty collection, and writes nothing for them", async () => {
        const db = new FakeFirestore();
        const { out, ctx } = context();
        await exportFirestore(ctx, { paths: ["users/{UID}", "users/{UID}/orders"], queries: ["orders:userId"] }, db, "__name__");
        expect(out.objects.size).toBe(0);
        expect(ctx.notes).toEqual([
            { source: "firestore", path: "users/u1", note: "missing" },
            { source: "firestore", path: "users/u1/orders", note: "empty" },
            { source: "firestore", path: "orders.where-userId", note: "empty" },
        ]);
    });

    it("fails with invalid-settings on a bad path", async () => {
        const { ctx } = context();
        await expect(exportFirestore(ctx, { paths: ["users//{UID}"], queries: [] }, new FakeFirestore(), "__name__")).rejects.toMatchObject({ code: "invalid-settings" });
        await expect(exportFirestore(ctx, { paths: [], queries: ["orders"] }, new FakeFirestore(), "__name__")).rejects.toMatchObject({ code: "invalid-settings" });
    });
});

describe("database", () => {
    it("writes each path's value and notes null", async () => {
        const values: Record<string, unknown> = { "users/u1": { name: "Ada" }, "scores/u1": 42 };
        const db = { ref: (p: string) => ({ get: async () => ({ val: () => values[p] ?? null }) }) };
        const { ctx, read } = context();
        await exportDatabase(ctx, ["/users/{UID}", "scores/{UID}", "empty/{UID}"], db);
        expect(JSON.parse(read("database/users/u1.json")!)).toEqual({ name: "Ada" });
        expect(read("database/scores/u1.json")).toBe("42\n");
        expect(ctx.notes).toEqual([{ source: "database", path: "empty/u1", note: "missing" }]);
    });
    it("refuses a path with characters a database key cannot hold", async () => {
        const { ctx } = context();
        await expect(exportDatabase(ctx, ["a.b/{UID}"], { ref: () => ({ get: async () => ({ val: () => null }) }) })).rejects.toMatchObject({ code: "invalid-settings" });
    });
});

describe("storage", () => {
    it("exports the object and everything under the folder, never a sibling or the output", async () => {
        const storage = new FakeStorage("default-bucket");
        const def = storage.bucket(null);
        def.objects.set("media/u1/a.png", Buffer.from("a"));
        def.objects.set("media/u1/sub/b.png", Buffer.from("bb"));
        def.objects.set("media/u10/c.png", Buffer.from("c"));
        def.objects.set("u1-pic.png", Buffer.from("p"));
        def.objects.set("user-exports/u1/old.zip", Buffer.from("zip"));
        storage.bucket("logs").objects.set("u1-logs.txt", Buffer.from("log"));
        const { ctx, read } = context();
        await exportStorage(
            ctx,
            { paths: ["{DEFAULT}/media/{UID}", "{DEFAULT}/{UID}-pic.png", "logs/{UID}-logs.txt", "{DEFAULT}/user-exports/{UID}", "{DEFAULT}/media/{UID}"], outputBucket: "default-bucket", outputPrefix: "user-exports" },
            storage,
        );
        expect(ctx.sink.files.map((f) => f.path)).toEqual([
            "storage/default-bucket/media/u1/a.png",
            "storage/default-bucket/media/u1/sub/b.png",
            "storage/default-bucket/u1-pic.png",
            "storage/logs/u1-logs.txt",
        ]);
        expect(read("storage/default-bucket/media/u1/sub/b.png")).toBe("bb");
        expect(ctx.notes).toEqual([{ source: "storage", path: "default-bucket/user-exports/u1", note: "missing" }]);
    });

    it("pages the listing", async () => {
        const storage = new FakeStorage();
        for (let i = 0; i < 2500; i++) storage.bucket(null).objects.set(`f/u1/${i}`, Buffer.from("x"));
        const { ctx } = context();
        await exportStorage(ctx, { paths: ["{DEFAULT}/f/{UID}"], outputBucket: "out", outputPrefix: "user-exports" }, storage);
        expect(ctx.sink.files).toHaveLength(2500);
    });
});

describe("auth", () => {
    it("writes the user record without the password hash and salt", async () => {
        const auth = { getUser: async (uid: string) => ({ toJSON: () => ({ uid, email: "a@b.c", passwordHash: "h", passwordSalt: "s" }) }) };
        const { ctx, read } = context();
        await exportAuth(ctx, auth);
        expect(JSON.parse(read("auth.json")!)).toEqual({ uid: "u1", email: "a@b.c" });
    });
    it("notes a user that does not exist", async () => {
        const auth = { getUser: async () => Promise.reject(Object.assign(new Error("nope"), { code: "auth/user-not-found" })) };
        const { ctx, out } = context();
        await exportAuth(ctx, auth);
        expect(out.objects.size).toBe(0);
        expect(ctx.notes).toEqual([{ source: "auth", path: "u1", note: "missing" }]);
    });
});
