import { describe, expect, it } from "vitest";
import { kitLogger } from "../../_common/src/log.js";
import type { Mode } from "../../_common/src/mode.js";
import { type BucketLike, type Config, configProblem, deletePrefixPage, handleDeleted, handleUpdated, PAGE_SIZE, type PrefixPagePayload } from "../src/lib.js";

const BUCKET = "demo.firebasestorage.app";

function config(over: Partial<Config> = {}): Config {
    return {
        mode: "enforce",
        collectionPath: "users/{uid}/posts",
        bucket: BUCKET,
        fileFields: ["photo", "gallery", "images.cover"],
        prefixTemplate: "",
        allowedPrefix: "",
        onUpdate: false,
        maxObjectsPerDocument: 1000,
        ...over,
    };
}

class FakeBucket implements BucketLike {
    objects: Set<string>;
    lists: Array<{ prefix: string; pageToken: string | null }> = [];
    failOn = new Set<string>();
    constructor(names: string[]) {
        this.objects = new Set(names);
    }
    async list(prefix: string, maxResults: number, pageToken: string | null) {
        this.lists.push({ prefix, pageToken });
        const all = [...this.objects].filter((n) => n.startsWith(prefix)).sort();
        const start = pageToken === null ? 0 : all.findIndex((n) => n > pageToken);
        const names = start < 0 ? [] : all.slice(start, start + maxResults);
        const last = names[names.length - 1];
        const more = start >= 0 && start + maxResults < all.length;
        return { names, nextPageToken: more && last ? last : null };
    }
    async delete(name: string) {
        if (this.failOn.has(name)) throw Object.assign(new Error("boom"), { code: 503 });
        return this.objects.delete(name) ? ("deleted" as const) : ("missing" as const);
    }
}

function harness(names: string[], mode: Mode = "enforce") {
    const lines: Array<{ level: string; message: string; fields: Record<string, unknown> }> = [];
    const at = (level: string) => (message: string, fields?: unknown) => lines.push({ level, message, fields: (fields ?? {}) as Record<string, unknown> });
    const sink = { debug: at("debug"), info: at("info"), warn: at("warn"), error: at("error") };
    const bucket = new FakeBucket(names);
    const queued: Array<{ data: PrefixPagePayload; id?: string }> = [];
    const queue = {
        async enqueue(data: PrefixPagePayload, options?: { id?: string }) {
            if (queued.some((q) => q.id === options?.id)) throw Object.assign(new Error("exists"), { code: "functions/task-already-exists" });
            queued.push({ data, id: options?.id });
        },
    };
    const deps = { bucket, queue, log: kitLogger({ kit: "storage-reference-cleanup", instance: "test", mode }, sink) };
    return { bucket, queued, deps, lines };
}

const EVENT = { id: "evt-1", document: "users/u1/posts/p1", params: { uid: "u1", documentId: "p1" } };

describe("configProblem", () => {
    it("accepts a usable configuration", () => expect(configProblem(config())).toBeNull());
    it.each<[string, Partial<Config>, RegExp]>([
        ["nothing to delete", { fileFields: [" "], prefixTemplate: "" }, /nothing to delete/],
        ["an empty bucket", { bucket: " " }, /BUCKET/],
        ["a template without {documentId}", { prefixTemplate: "users/{uid}/" }, /documentId/],
        ["a template with an unknown wildcard", { prefixTemplate: "x/{postId}/{documentId}/" }, /postId/],
        ["an unsafe ALLOWED_PREFIX", { allowedPrefix: "../x" }, /ALLOWED_PREFIX/],
        ["a cap of 0", { maxObjectsPerDocument: 0 }, /MAX_OBJECTS_PER_DOCUMENT/],
    ])("refuses %s", (_name, over, why) => expect(configProblem(config(over))).toMatch(why));

    it("refuses at start: logs an error and deletes nothing", async () => {
        const h = harness(["a.png"]);
        await handleDeleted(EVENT, { photo: "a.png" }, config({ prefixTemplate: "users/{uid}/" }), h.deps);
        expect(h.bucket.objects.has("a.png")).toBe(true);
        expect(h.lines.some((l) => l.level === "error")).toBe(true);
    });
});

describe("handleDeleted, field references", () => {
    const data = {
        photo: `gs://${BUCKET}/a.png`,
        gallery: [`https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/g%2F1.png?alt=media&token=t`, "g/2.png"],
        images: { cover: "gs://other/x.png" },
        title: "keep/me.png",
    };

    it("simulate lists what it would delete and deletes nothing", async () => {
        const h = harness(["a.png", "g/1.png", "g/2.png", "keep/me.png"], "simulate");
        await handleDeleted(EVENT, data, config({ mode: "simulate" }), h.deps);
        expect(h.bucket.objects.size).toBe(4);
        const line = h.lines.find((l) => l.message.startsWith("[simulate] Would delete the referenced files."));
        expect(line?.fields).toMatchObject({ count: 3, sample: ["a.png", "g/1.png", "g/2.png"], deleted: 3 });
        expect(h.lines.every((l) => l.message.startsWith("[simulate] "))).toBe(true);
    });

    it("enforce deletes each referenced object, never another bucket's, never an unlisted field's", async () => {
        const h = harness(["a.png", "g/1.png", "g/2.png", "keep/me.png", "x.png"]);
        await handleDeleted(EVENT, data, config(), h.deps);
        expect([...h.bucket.objects].sort()).toEqual(["keep/me.png", "x.png"]);
        expect(h.lines.some((l) => l.level === "warn" && /another bucket/.test(l.message))).toBe(true);
    });

    it("an already missing object is success, and a second delivery finds nothing", async () => {
        const h = harness(["a.png"]);
        await handleDeleted(EVENT, data, config(), h.deps);
        await handleDeleted(EVENT, data, config(), h.deps);
        const last = h.lines.filter((l) => /Deleted the referenced files/.test(l.message)).at(-1);
        expect(last?.fields).toMatchObject({ deleted: 0, alreadyGone: 3, failed: 0 });
    });

    it("more references than MAX_OBJECTS_PER_DOCUMENT: error log, nothing deleted", async () => {
        const h = harness(["a.png", "g/1.png", "g/2.png"]);
        await handleDeleted(EVENT, data, config({ maxObjectsPerDocument: 2 }), h.deps);
        expect(h.bucket.objects.size).toBe(3);
        expect(h.lines.some((l) => l.level === "error" && /MAX_OBJECTS_PER_DOCUMENT/.test(l.message))).toBe(true);
    });

    it("ALLOWED_PREFIX: an object outside it is never deleted", async () => {
        const h = harness(["uploads/a.png", "uploads-private/b.png", "c.png"]);
        await handleDeleted(EVENT, { gallery: ["uploads/a.png", "uploads-private/b.png", "c.png"] }, config({ allowedPrefix: "uploads" }), h.deps);
        expect([...h.bucket.objects].sort()).toEqual(["c.png", "uploads-private/b.png"]);
        expect(h.lines.some((l) => l.level === "warn" && /outside ALLOWED_PREFIX/.test(l.message))).toBe(true);
    });

    it("a failed deletion throws so the event is retried, after deleting the rest", async () => {
        const h = harness(["a.png", "g/1.png", "g/2.png"]);
        h.bucket.failOn.add("g/1.png");
        await expect(handleDeleted(EVENT, data, config(), h.deps)).rejects.toThrow(/retried/);
        expect([...h.bucket.objects]).toEqual(["g/1.png"]);
        h.bucket.failOn.clear();
        await handleDeleted(EVENT, data, config(), h.deps);
        expect(h.bucket.objects.size).toBe(0);
    });

    it("a document with no data deletes nothing", async () => {
        const h = harness(["a.png"]);
        await handleDeleted(EVENT, undefined, config(), h.deps);
        expect(h.bucket.objects.size).toBe(1);
    });
});

describe("handleDeleted, folder", () => {
    const folder = (n: number) => Array.from({ length: n }, (_, i) => `users/u1/posts/p1/f${String(i).padStart(4, "0")}.png`);
    const prefixConfig = (over: Partial<Config> = {}) => config({ fileFields: [], prefixTemplate: "users/{uid}/posts/{documentId}/", ...over });

    it("deletes a small folder in the event function, every level, nothing beside it", async () => {
        const h = harness([...folder(3), "users/u1/posts/p1/sub/deep.png", "users/u1/posts/p10/x.png", "users/u1/other.png"]);
        await handleDeleted(EVENT, {}, prefixConfig(), h.deps);
        expect([...h.bucket.objects].sort()).toEqual(["users/u1/other.png", "users/u1/posts/p10/x.png"]);
        expect(h.bucket.lists).toEqual([{ prefix: "users/u1/posts/p1/", pageToken: null }]);
        expect(h.queued).toEqual([]);
    });

    it("hands the rest of a large folder to deletePrefixPage tasks, carrying the counts", async () => {
        const h = harness(folder(PAGE_SIZE + 20));
        await handleDeleted(EVENT, { photo: "a.png" }, prefixConfig({ fileFields: ["photo"] }), h.deps);
        expect(h.bucket.objects.size).toBe(20);
        expect(h.queued).toHaveLength(1);
        const task = h.queued[0]!;
        expect(task.id).toBe("evt-1-p1");
        expect(task.data).toMatchObject({ runId: "evt-1", page: 1, prefix: "users/u1/posts/p1/", counted: PAGE_SIZE + 1, deleted: PAGE_SIZE });
        await deletePrefixPage(task.data, prefixConfig(), h.deps);
        expect(h.bucket.objects.size).toBe(0);
        expect(h.queued).toHaveLength(1);
        expect(h.lines.some((l) => /folder is done/.test(l.message))).toBe(true);
    });

    it("simulate walks every page with the page token and deletes nothing", async () => {
        const h = harness(folder(PAGE_SIZE * 2 + 5), "simulate");
        const c = prefixConfig({ mode: "simulate", maxObjectsPerDocument: 5000 });
        await handleDeleted(EVENT, {}, c, h.deps);
        while (h.queued.length > 0 && h.queued.length < 10) {
            const before = h.queued.length;
            await deletePrefixPage(h.queued[before - 1]!.data, c, h.deps);
            if (h.queued.length === before) break;
        }
        expect(h.bucket.objects.size).toBe(PAGE_SIZE * 2 + 5);
        expect(h.queued.map((q) => q.data.page)).toEqual([1, 2]);
        expect(h.bucket.lists.map((l) => l.pageToken === null)).toEqual([true, false, false]);
        const done = h.lines.find((l) => /folder is done/.test(l.message));
        expect(done?.fields).toMatchObject({ folderTotal: PAGE_SIZE * 2 + 5 });
    });

    it("the cap stops the chain with an error log", async () => {
        const h = harness(folder(PAGE_SIZE + 20));
        const c = prefixConfig({ maxObjectsPerDocument: PAGE_SIZE + 10 });
        await handleDeleted(EVENT, {}, c, h.deps);
        await deletePrefixPage(h.queued[0]!.data, c, h.deps);
        expect(h.bucket.objects.size).toBe(20);
        expect(h.queued).toHaveLength(1);
        expect(h.lines.some((l) => l.level === "error" && /MAX_OBJECTS_PER_DOCUMENT/.test(l.message))).toBe(true);
    });

    it("an enqueue already done (a retried event) is not an error", async () => {
        const h = harness(folder(PAGE_SIZE + 1), "simulate");
        const c = prefixConfig({ mode: "simulate" });
        await handleDeleted(EVENT, {}, c, h.deps);
        await handleDeleted(EVENT, {}, c, h.deps);
        expect(h.queued).toHaveLength(1);
    });

    it("a second delivery after the folder is gone finds nothing", async () => {
        const h = harness(folder(2));
        await handleDeleted(EVENT, {}, prefixConfig(), h.deps);
        await handleDeleted(EVENT, {}, prefixConfig(), h.deps);
        const last = h.lines.filter((l) => /page of the document's folder/.test(l.message)).at(-1);
        expect(last?.fields).toMatchObject({ count: 0, deleted: 0 });
    });

    it("a folder outside ALLOWED_PREFIX is left", async () => {
        const h = harness(folder(2));
        await handleDeleted(EVENT, {}, prefixConfig({ allowedPrefix: "uploads/" }), h.deps);
        expect(h.bucket.objects.size).toBe(2);
        expect(h.bucket.lists).toEqual([]);
    });

    it("an event without a param value gets no folder", async () => {
        const h = harness(folder(2));
        await handleDeleted({ ...EVENT, params: { uid: "u1", documentId: "" } }, {}, prefixConfig(), h.deps);
        expect(h.bucket.lists).toEqual([]);
        expect(h.lines.some((l) => l.level === "warn" && /could not be filled/.test(l.message))).toBe(true);
    });

    it("never trusts a task payload's folder", async () => {
        const h = harness(["a.png", "uploads/x/a.png"]);
        const bad = (over: Partial<PrefixPagePayload>): PrefixPagePayload => ({
            runId: "evt-1", page: 1, documentPath: "d", prefix: "uploads/x/", pageToken: null, counted: 0, deleted: 0, ...over,
        });
        const c = prefixConfig({ allowedPrefix: "uploads/" });
        for (const payload of [bad({ prefix: "" }), bad({ prefix: "/" }), bad({ prefix: "uploads/../" }), bad({ prefix: "uploads/x" }), bad({ prefix: "other/" }), bad({ counted: -1 })]) {
            await deletePrefixPage(payload, c, h.deps);
        }
        expect(h.bucket.lists).toEqual([]);
        expect(h.bucket.objects.size).toBe(2);
        await deletePrefixPage(bad({}), c, h.deps);
        expect([...h.bucket.objects]).toEqual(["a.png"]);
    });
});

describe("handleUpdated", () => {
    const on = config({ onUpdate: true });

    it("does nothing when ON_UPDATE is off", async () => {
        const h = harness(["a.png"]);
        await handleUpdated(EVENT, { photo: "a.png" }, {}, config(), h.deps);
        expect(h.bucket.objects.size).toBe(1);
        expect(h.lines).toEqual([]);
    });

    it("deletes a reference present before and absent after", async () => {
        const h = harness(["a.png", "b.png", "c.png"]);
        await handleUpdated(EVENT, { photo: "a.png", gallery: ["b.png", "c.png"] }, { photo: "new.png", gallery: ["c.png"] }, on, h.deps);
        expect([...h.bucket.objects].sort()).toEqual(["c.png"]);
    });

    it("keeps a reference that moved to another configured field, or changed form", async () => {
        const h = harness(["a.png", "b.png"]);
        await handleUpdated(
            EVENT,
            { photo: "a.png", gallery: ["b.png"] },
            { images: { cover: `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/a.png?alt=media` }, gallery: [`gs://${BUCKET}/b.png`] },
            on,
            h.deps,
        );
        expect(h.bucket.objects.size).toBe(2);
    });

    it("simulate deletes nothing", async () => {
        const h = harness(["a.png"], "simulate");
        await handleUpdated(EVENT, { photo: "a.png" }, {}, { ...on, mode: "simulate" }, h.deps);
        expect(h.bucket.objects.size).toBe(1);
        expect(h.lines.some((l) => l.message.startsWith("[simulate] Would delete"))).toBe(true);
    });

    it("never touches the folder", async () => {
        const h = harness(["users/u1/posts/p1/a.png"]);
        await handleUpdated(EVENT, { photo: "x.png" }, {}, { ...on, prefixTemplate: "users/{uid}/posts/{documentId}/" }, h.deps);
        expect(h.bucket.lists).toEqual([]);
        expect(h.bucket.objects.size).toBe(1);
    });
});
