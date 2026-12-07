// The extension's jest tests (functions/__tests__ at 0.4.0: adapter, util,
// config and functions), ported to vitest against the copied code, plus a
// table of every Firestore value type, the param regexes and the hidden key.
import { Firestore, GeoPoint, Timestamp, type DocumentSnapshot } from "firebase-admin/firestore";
import type { Change } from "firebase-functions/firestore";
import { beforeEach, describe, expect, it, vi } from "vitest";

const logger = vi.hoisted(() => ({ log: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock("firebase-functions/logger", () => ({ logger }));

import { configure } from "../src/logs.js";
import { constructClientAgents } from "../src/meilisearch/agents.js";
import { adaptDocumentForMeilisearch, adaptFieldsForMeilisearch, handleWrite, type MeilisearchIndex, type PluginConfiguration, validateDocumentId } from "../src/lib.js";
import { ChangeType, getChangedDocumentId, getChangeType } from "../src/util.js";

const movie = {
    id: "0jKUH3XUNXFyujm3rZAa",
    document: {
        title: "The Lord of the Rings: The Fellowship of the Ring",
        genre: ["Adventure", "Fantasy", "Action"],
        overview: "Young hobbit Frodo Baggins, after inheriting a mysterious ring from his uncle Bilbo, must leave his home.",
        poster: "https://image.tmdb.org/t/p/w500/6oom5QYQ2yQTMJIbnvbkBL9cHo6.jpg",
        release_date: 1008633600,
    } as Record<string, unknown>,
};

function snap(id: string, data?: Record<string, unknown>): DocumentSnapshot {
    // data() returns a fresh copy each call, as the Admin SDK's does.
    return { id, exists: data !== undefined, data: () => (data === undefined ? undefined : { ...data }) } as unknown as DocumentSnapshot;
}
const change = (before: DocumentSnapshot, after: DocumentSnapshot) => ({ before, after }) as Change<DocumentSnapshot>;

const config = (fieldsToIndex = ""): PluginConfiguration => ({
    location: "us-central1",
    collectionPath: "collection",
    meilisearch: { host: "http://127.0.0.1:7700", apiKey: "masterKey", indexUid: "example", fieldsToIndex },
});

function fakeIndex() {
    return {
        addDocuments: vi.fn(async () => ({ taskUid: 7 })),
        deleteDocument: vi.fn(async () => ({ taskUid: 8 })),
    } satisfies MeilisearchIndex;
}

beforeEach(() => {
    vi.clearAllMocks();
    configure(config());
});

describe("adaptDocument (upstream adapter.test.ts)", () => {
    it("with fields not set", () => {
        expect(adaptDocumentForMeilisearch(movie.id, snap(movie.id, movie.document), "")).toStrictEqual({ _firestore_id: movie.id, ...movie.document });
    });
    it("with fields not set and an id field in the document", () => {
        expect(adaptDocumentForMeilisearch(movie.id, snap(movie.id, { id: "12345", ...movie.document }), "")).toStrictEqual({
            _firestore_id: movie.id,
            id: "12345",
            ...movie.document,
        });
    });
    it("with fields set", () => {
        expect(adaptDocumentForMeilisearch(movie.id, snap(movie.id, movie.document), "title,overview,release_date")).toStrictEqual({
            _firestore_id: movie.id,
            title: movie.document.title,
            overview: movie.document.overview,
            release_date: movie.document.release_date,
        });
    });
    // The extension's docs say a _firestore_id field of the document is
    // ignored; its code drops the document's id field and lets the
    // document's _firestore_id win over the document id. Kept as it is.
    it("a document with its own _firestore_id: id dropped, its _firestore_id kept", () => {
        expect(adaptDocumentForMeilisearch("d1", snap("d1", { _firestore_id: "x", id: "y", a: 1 }), "")).toStrictEqual({ _firestore_id: "x", a: 1 });
    });
    it("a field list split on spaces or commas; '*' means every field", () => {
        expect(adaptFieldsForMeilisearch({ a: 1, b: 2, c: 3 }, "a, c")).toStrictEqual({ a: 1, c: 3 });
        expect(adaptFieldsForMeilisearch({ a: 1, b: 2 }, "*")).toStrictEqual({ a: 1, b: 2 });
    });
});

describe("adaptValues (upstream adapter.test.ts)", () => {
    it("an id value", () => {
        expect(adaptFieldsForMeilisearch({ id: movie.id }, "id")).toStrictEqual({ id: movie.id });
    });
    it("a geo point named _geo becomes {lat, lng}", () => {
        expect(adaptFieldsForMeilisearch({ _geo: new GeoPoint(48.866667, 2.333333) }, "_geo")).toStrictEqual({ _geo: { lat: 48.866667, lng: 2.333333 } });
        expect(logger.info).toHaveBeenCalledWith(
            "A GeoPoint was found with the field name '_geo' for compatibility with Meilisearch the field 'latitude' was renamed to 'lat' and the field 'longitude' to 'lng'",
        );
    });
    it("a geo point under another name is kept as it is", () => {
        const geoPoint = new GeoPoint(48.866667, 2.333333);
        expect(adaptFieldsForMeilisearch({ wrong_geo: geoPoint }, "wrong_geo")).toStrictEqual({ wrong_geo: geoPoint });
        expect(logger.info).toHaveBeenCalledWith("A GeoPoint was found without the field name '_geo' if you want to use the geoSearch with Meilisearch rename it to '_geo'");
    });
    it("a _geo field that is not a geo point is dropped", () => {
        expect(adaptFieldsForMeilisearch({ _geo: null }, "_geo")).toStrictEqual({});
        expect(adaptFieldsForMeilisearch({ _geo: { lat: 1, lng: 2 } }, "")).toStrictEqual({});
    });
});

describe("every Firestore value type goes through unchanged but a _geo geo point", () => {
    const ts = Timestamp.fromMillis(1_700_000_000_000);
    const ref = new Firestore({ projectId: "demo-test" }).doc("a/b");
    const bytes = Buffer.from("hi");
    it.each([
        ["string", "text"],
        ["integer", 42],
        ["double", 4.2],
        ["boolean", true],
        ["null", null],
        ["array", [1, "two", { three: 3 }]],
        ["map", { nested: { deep: [1] } }],
        ["timestamp", ts],
        ["reference", ref],
        ["bytes", bytes],
        ["geo point (not _geo)", new GeoPoint(1, 2)],
    ])("%s", (_name, value) => {
        expect(adaptDocumentForMeilisearch("d", snap("d", { f: value }), "")).toStrictEqual({ _firestore_id: "d", f: value });
    });
});

describe("getChangeType and getChangedDocumentId (upstream util.test.ts)", () => {
    it("create, update and delete", () => {
        expect(getChangeType(change(snap("1"), snap("1", { foo: "bar" })))).toEqual(ChangeType.CREATE);
        expect(getChangeType(change(snap("1", { foo: "bar" }), snap("1", { foo: "bars" })))).toEqual(ChangeType.UPDATE);
        expect(getChangeType(change(snap("1", { foo: "bar" }), snap("1")))).toEqual(ChangeType.DELETE);
    });
    it("the id of the document after, or before for a delete", () => {
        expect(getChangedDocumentId(change(snap("1"), snap("2", {})))).toEqual("2");
        expect(getChangedDocumentId(change(snap("1", {}), snap("2")))).toEqual("1");
    });
});

describe("validateDocumentId", () => {
    it.each([
        ["abcDEF09-_", true],
        ["with.dot", false],
        ["with space", false],
        ["é", false],
    ])("%s → %s", (id, ok) => expect(validateDocumentId(id)).toBe(ok));
});

describe("indexingWorker's body (upstream functions.test.ts)", () => {
    it("a create adds the document with _firestore_id as primary key", async () => {
        const index = fakeIndex();
        await handleWrite(change(snap(movie.id), snap(movie.id, movie.document)), index, config());
        expect(index.addDocuments).toHaveBeenCalledWith([{ _firestore_id: movie.id, ...movie.document }], { primaryKey: "_firestore_id" });
        expect(logger.info).toHaveBeenCalledWith(`Creating new document ${movie.id} in Meilisearch index: example`);
        expect(logger.info).toHaveBeenCalledWith(`Document addition request for document with ID ${movie.id} added to task list (task ID 7).`);
        expect(logger.log).toHaveBeenCalledWith("Completed execution of extension");
    });
    it("a create keeps an id field of the document", async () => {
        const index = fakeIndex();
        await handleWrite(change(snap(movie.id), snap(movie.id, { id: "12345", ...movie.document })), index, config());
        expect(index.addDocuments).toHaveBeenCalledWith([{ _firestore_id: movie.id, id: "12345", ...movie.document }], { primaryKey: "_firestore_id" });
    });
    it("a create with fields to index sends only those", async () => {
        const index = fakeIndex();
        await handleWrite(change(snap(movie.id), snap(movie.id, movie.document)), index, config("title,overview"));
        expect(index.addDocuments).toHaveBeenCalledWith([{ _firestore_id: movie.id, title: movie.document.title, overview: movie.document.overview }], {
            primaryKey: "_firestore_id",
        });
    });
    it("an update adds the document again, with no options", async () => {
        const index = fakeIndex();
        await handleWrite(change(snap(movie.id, { title: "old" }), snap(movie.id, movie.document)), index, config());
        expect(index.addDocuments).toHaveBeenCalledWith([{ _firestore_id: movie.id, ...movie.document }]);
        expect(logger.info).toHaveBeenCalledWith(`Updating document ${movie.id} in Meilisearch index: example`);
        expect(logger.info).toHaveBeenCalledWith(`Document update request for document with ID ${movie.id} added to task list (task ID 7).`);
    });
    it("a delete deletes the document by id", async () => {
        const index = fakeIndex();
        await handleWrite(change(snap(movie.id, movie.document), snap(movie.id)), index, config());
        expect(index.deleteDocument).toHaveBeenCalledWith(movie.id);
        expect(index.addDocuments).not.toHaveBeenCalled();
        expect(logger.info).toHaveBeenCalledWith(`Deleting document ${movie.id} in Meilisearch index: example`);
        expect(logger.info).toHaveBeenCalledWith(`Document deletion request for document with ID ${movie.id} added to task list (task ID 8).`);
    });
    it("an id Meilisearch refuses is logged and nothing is sent", async () => {
        const index = fakeIndex();
        await handleWrite(change(snap("a.b"), snap("a.b", { x: 1 })), index, config());
        await handleWrite(change(snap("a.b", { x: 1 }), snap("a.b", { x: 2 })), index, config());
        await handleWrite(change(snap("a.b", { x: 1 }), snap("a.b")), index, config());
        expect(index.addDocuments).not.toHaveBeenCalled();
        expect(index.deleteDocument).not.toHaveBeenCalled();
        const tail = "The document id can only contain case-insensitive alphanumeric characters (abcDEF), hyphens (-) or underscores(_).";
        expect(logger.error.mock.calls.map((c) => c[0])).toEqual([
            `Could not create document with id: a.b. ${tail}`,
            `Could not update document with id: a.b.${tail}`,
            `Could not delete document with id: a.b. ${tail}`,
        ]);
    });
    it("a Meilisearch failure is logged, not thrown (no retry)", async () => {
        const index = fakeIndex();
        const err = new Error("unreachable");
        index.addDocuments.mockRejectedValueOnce(err);
        await expect(handleWrite(change(snap("d"), snap("d", { a: 1 })), index, config())).resolves.toBeUndefined();
        expect(logger.error).toHaveBeenCalledWith("Unhandled error occurred during processing:", err);
        expect(logger.log).toHaveBeenCalledWith("Completed execution of extension");
    });
});

describe("logs", () => {
    it("show the configuration with the API key hidden", async () => {
        configure(config());
        await handleWrite(change(snap("d", { a: 1 }), snap("d")), fakeIndex(), config());
        const [message, shown] = logger.log.mock.calls[0];
        expect(message).toBe("Started execution of extension with configuration");
        expect(shown).toStrictEqual({ ...config(), meilisearch: { ...config().meilisearch, apiKey: "********" } });
        expect(JSON.stringify(logger.log.mock.calls)).not.toContain("masterKey");
    });
    it("an empty key stays empty", async () => {
        const c = config();
        c.meilisearch.apiKey = "";
        configure(c);
        await handleWrite(change(snap("d", { a: 1 }), snap("d")), fakeIndex(), c);
        expect(logger.log.mock.calls[0][1].meilisearch.apiKey).toBe("");
    });
});

it("the client agent names the extension's version, as the extension did", () => {
    expect(constructClientAgents()).toEqual(["Meilisearch Firebase (v0.4.0)"]);
});

describe("the params' regexes (upstream config.test.ts)", async () => {
    const { readExtensionParams } = await import("../../_common/src/extension-params.js");
    const { readFileSync } = await import("node:fs");
    const params = Object.fromEntries(readExtensionParams(readFileSync(new URL("./fixtures/extension.yaml", import.meta.url), "utf8")).map((p) => [p.param, p]));
    const re = (name: string) => new RegExp(params[name].validationRegex as string);
    it.each([
        ["foo bar", false],
        ["field1,field2,field3", true],
        ["field_1,field_2,field_3", true],
        ["field-1,field-2,field-3", true],
    ])("MEILISEARCH_FIELDS_TO_INDEX %s → %s", (text, ok) => expect(re("MEILISEARCH_FIELDS_TO_INDEX").test(text)).toBe(ok));
    it.each([
        ["", false],
        ["foo bar", false],
        ["index_1", true],
        ["index-1", true],
    ])("MEILISEARCH_INDEX_NAME %s → %s", (text, ok) => expect(re("MEILISEARCH_INDEX_NAME").test(text)).toBe(ok));
    it("MEILISEARCH_HOST has no validation, as in the extension", () => {
        expect(params.MEILISEARCH_HOST.validationRegex).toBeUndefined();
    });
});
