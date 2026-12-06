// Behaviour of the ported shortener. The extension (0.2.7) ships no tests of
// its own, so these pin what its code does: which writes shorten, which
// leave the document alone, how Bitly is called and what a failure does.
import { FieldValue } from "firebase-admin/firestore";
import { beforeEach, describe, expect, it, vi } from "vitest";

const logged = vi.hoisted(() => ({ lines: [] as Array<{ level: string; message: string; extra: unknown[] }> }));
vi.mock("firebase-functions/logger", () => ({
    logger: {
        log: (message: string, ...extra: unknown[]) => logged.lines.push({ level: "log", message, extra }),
        error: (message: string, ...extra: unknown[]) => logged.lines.push({ level: "error", message, extra }),
    },
}));

const { BITLY_API_URL, FirestoreBitlyUrlShortener, handleWrite } = await import("../src/lib.js");
const logs = await import("../src/logs.js");

type Data = Record<string, unknown> | undefined;

function snapshot(data: Data, path = "urls/doc1") {
    return { exists: data !== undefined, data: () => data, ref: { path } } as never;
}

function change(before: Data, after: Data) {
    return { before: snapshot(before), after: snapshot(after) } as never;
}

function setup(bitly: { status?: number; statusText?: string; body?: unknown; throws?: Error } = {}) {
    const updates: Array<{ path: string; field: string; value: unknown }> = [];
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const firestore = {
        runTransaction: vi.fn(async (fn: (t: unknown) => Promise<void>) =>
            fn({ update: (ref: { path: string }, field: string, value: unknown) => updates.push({ path: ref.path, field, value }) }),
        ),
    };
    const events = {
        recordErrorEvent: vi.fn(async () => undefined),
        recordSuccessEvent: vi.fn(async () => undefined),
    };
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
        requests.push({ url, init });
        if (bitly.throws) throw bitly.throws;
        const status = bitly.status ?? 200;
        return {
            ok: status >= 200 && status < 300,
            status,
            statusText: bitly.statusText ?? "OK",
            json: async () => bitly.body ?? { link: "https://bit.ly/abc123" },
        };
    });
    const shortener = new FirestoreBitlyUrlShortener("url", "shortUrl", "token-1", {
        firestore: firestore as never,
        events,
        fetch: fetch as never,
        bitlyApiUrl: BITLY_API_URL,
    });
    return { shortener, updates, requests, events, firestore };
}

const messages = () => logged.lines.map((l) => l.message);

beforeEach(() => {
    logged.lines = [];
    logs.configure({
        bitlyAccessToken: "token-1",
        collectionPath: "urls",
        location: "us-central1",
        shortUrlFieldName: "shortUrl",
        urlFieldName: "url",
        database: "(default)",
        databaseRegion: "nam5",
    });
});

describe("a created document", () => {
    it("with a URL is shortened and the short URL written back", async () => {
        const t = setup();
        await t.shortener.onDocumentWrite(change(undefined, { url: "https://example.com/a" }));
        expect(t.requests).toHaveLength(1);
        expect(t.requests[0]!.url).toBe("https://api-ssl.bitly.com/v4/bitlinks");
        expect(t.requests[0]!.init.method).toBe("POST");
        expect(t.requests[0]!.init.headers).toEqual({ Authorization: "Bearer token-1", "Content-Type": "application/json" });
        expect(JSON.parse(String(t.requests[0]!.init.body))).toEqual({ long_url: "https://example.com/a" });
        expect(t.updates).toEqual([{ path: "urls/doc1", field: "shortUrl", value: "https://bit.ly/abc123" }]);
        expect(t.events.recordSuccessEvent).toHaveBeenCalledWith({ subject: "urls/doc1", data: { url: "https://bit.ly/abc123" } });
        expect(messages()).toContain("Document was created with a URL");
        expect(messages()).toContain("Completed execution of extension");
    });

    it("without a URL is left alone", async () => {
        const t = setup();
        await t.shortener.onDocumentWrite(change(undefined, { title: "no link" }));
        expect(t.requests).toHaveLength(0);
        expect(t.updates).toHaveLength(0);
        expect(messages()).toContain("Document was created without a URL, no processing is required");
    });
});

describe("an updated document", () => {
    it("whose URL did not change is left alone (the kit's own write lands here)", async () => {
        const t = setup();
        await t.shortener.onDocumentWrite(change({ url: "https://example.com/a" }, { url: "https://example.com/a", shortUrl: "https://bit.ly/abc123" }));
        expect(t.requests).toHaveLength(0);
        expect(t.updates).toHaveLength(0);
        expect(messages()).toContain("Document was updated, URL has not changed, no processing is required");
    });

    it("whose URL changed is shortened again", async () => {
        const t = setup({ body: { link: "https://bit.ly/new" } });
        await t.shortener.onDocumentWrite(change({ url: "https://example.com/a" }, { url: "https://example.com/b" }));
        expect(JSON.parse(String(t.requests[0]!.init.body))).toEqual({ long_url: "https://example.com/b" });
        expect(t.updates).toEqual([{ path: "urls/doc1", field: "shortUrl", value: "https://bit.ly/new" }]);
        expect(messages()).toContain("Document was updated, URL has changed");
    });

    it("whose URL was removed loses its short URL", async () => {
        const t = setup();
        await t.shortener.onDocumentWrite(change({ url: "https://example.com/a", shortUrl: "https://bit.ly/abc123" }, { shortUrl: "https://bit.ly/abc123" }));
        expect(t.requests).toHaveLength(0);
        expect(t.updates).toHaveLength(1);
        expect(t.updates[0]!.field).toBe("shortUrl");
        expect(FieldValue.delete().isEqual(t.updates[0]!.value as FieldValue)).toBe(true);
        expect(messages()).toContain("Document was updated, URL was deleted");
    });

    it("with no URL before or after is left alone", async () => {
        const t = setup();
        // Both missing: the values are equal, so the extension logs "not changed".
        await t.shortener.onDocumentWrite(change({ title: "a" }, { title: "b" }));
        expect(messages()).toContain("Document was updated, URL has not changed, no processing is required");
        // Two different empty values reach the "no URL" branch.
        await t.shortener.onDocumentWrite(change({ url: "" }, { url: null }));
        expect(messages()).toContain("Document was updated, no URL exists, no processing is required");
        expect(t.requests).toHaveLength(0);
        expect(t.updates).toHaveLength(0);
    });
});

it("a deleted document is left alone", async () => {
    const t = setup();
    await t.shortener.onDocumentWrite(change({ url: "https://example.com/a" }, undefined));
    expect(t.requests).toHaveLength(0);
    expect(t.firestore.runTransaction).not.toHaveBeenCalled();
    expect(messages()).toContain("Document was deleted, no processing is required");
});

it("does nothing when the URL and short URL fields are the same", async () => {
    const shortener = new FirestoreBitlyUrlShortener("url", "url", "token-1", {
        firestore: { runTransaction: vi.fn() } as never,
        events: { recordErrorEvent: vi.fn(), recordSuccessEvent: vi.fn() },
        fetch: vi.fn() as never,
        bitlyApiUrl: BITLY_API_URL,
    });
    await shortener.onDocumentWrite(change(undefined, { url: "https://example.com/a" }));
    expect(logged.lines.at(-1)).toMatchObject({
        level: "error",
        message: "The `URL` and `Short URL` field names must be different for this extension to function correctly",
    });
});

describe("a Bitly failure is logged, never thrown, and sends no onError event", () => {
    it("an error status", async () => {
        const t = setup({ status: 403, statusText: "Forbidden" });
        await t.shortener.onDocumentWrite(change(undefined, { url: "https://example.com/a" }));
        expect(t.updates).toHaveLength(0);
        expect(t.events.recordErrorEvent).not.toHaveBeenCalled();
        const failure = logged.lines.find((l) => l.message === "Error when shortening URL");
        expect((failure?.extra[0] as Error).message).toBe("Error shortening URL: Forbidden");
    });

    it("an answer without a link", async () => {
        const t = setup({ body: {} });
        await t.shortener.onDocumentWrite(change(undefined, { url: "https://example.com/a" }));
        expect(t.updates).toHaveLength(0);
        const failure = logged.lines.find((l) => l.message === "Error when shortening URL");
        expect((failure?.extra[0] as Error).message).toBe("Bitly response did not contain a link.");
    });

    it("a network error", async () => {
        const t = setup({ throws: new Error("socket hang up") });
        await expect(t.shortener.onDocumentWrite(change(undefined, { url: "https://example.com/a" }))).resolves.toBeUndefined();
        expect(t.updates).toHaveLength(0);
    });
});

it("a failed write back is thrown and sends an onError event", async () => {
    const t = setup();
    t.firestore.runTransaction.mockRejectedValueOnce(new Error("aborted"));
    // The failure happens inside shortenUrl's try, so, as in the extension, it is logged only.
    await t.shortener.onDocumentWrite(change(undefined, { url: "https://example.com/a" }));
    expect(t.events.recordErrorEvent).not.toHaveBeenCalled();
    // A removed URL writes outside that try: then the error is thrown and reported.
    t.firestore.runTransaction.mockRejectedValueOnce(new Error("aborted"));
    await expect(t.shortener.onDocumentWrite(change({ url: "https://example.com/a" }, { title: "x" }))).rejects.toThrow("aborted");
    expect(t.events.recordErrorEvent).toHaveBeenCalledWith(new Error("aborted"));
});

it("the start and init messages hide the token", () => {
    logs.start();
    logs.init();
    for (const line of logged.lines) {
        expect(line.extra[0]).toMatchObject({ bitlyAccessToken: "********", collectionPath: "urls" });
    }
});

describe("handleWrite", () => {
    it("sends start and completion events around the run, without the v1-compat getters", async () => {
        const calls: string[] = [];
        const data = change(undefined, { url: "https://example.com/a" });
        const event = { id: "e1", type: "google.cloud.firestore.document.v1.written", data, params: { documentId: "doc1" } } as Record<string, unknown>;
        Object.defineProperty(event, "context", { enumerable: true, get: () => ({ legacy: true }) });
        Object.defineProperty(event, "change", { enumerable: true, get: () => ({ legacy: true }) });
        const events = {
            recordStartEvent: vi.fn(async (payload: unknown) => void calls.push(`start ${JSON.stringify(Object.keys(payload as object))}`)),
            recordCompletionEvent: vi.fn(async () => void calls.push("completion")),
        };
        const shortener = { onDocumentWrite: vi.fn(async () => void calls.push("run")) };
        await handleWrite(event as never, shortener as never, events);
        expect(calls).toEqual(['start ["context","change"]', "run", "completion"]);
        expect(shortener.onDocumentWrite).toHaveBeenCalledWith(data);
        const startPayload = events.recordStartEvent.mock.calls[0]![0] as { context: Record<string, unknown>; change: unknown };
        expect(startPayload.context).toEqual({ id: "e1", type: "google.cloud.firestore.document.v1.written", params: { documentId: "doc1" } });
        expect(startPayload.change).toBe(data);
        expect(events.recordCompletionEvent).toHaveBeenCalledWith({ context: startPayload.context });
    });
});
