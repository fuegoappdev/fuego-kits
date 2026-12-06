import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { kitLogger } from "../../_common/src/log.js";
import { configFromValues, listValue, type Config } from "../src/config.js";
import { handleChange, VERSION, type WrittenEvent } from "../src/lib.js";

const NOW = Date.parse("2026-12-06T10:05:00.000Z");

function memoryLog() {
    const lines: Array<{ level: string; message: string; fields: Record<string, unknown> }> = [];
    const at = (level: string) => (message: string, fields: Record<string, unknown>) => lines.push({ level, message, fields });
    return { lines, log: kitLogger({ kit: "firestore-webhook", instance: "test" }, { debug: at("debug"), info: at("info"), warn: at("warn"), error: at("error") }) };
}

function fakeFetch(answer: number | Error = 200) {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetch = async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), init: init ?? {} });
        if (answer instanceof Error) throw answer;
        return new Response(null, { status: answer });
    };
    return { calls, fetch: fetch as typeof globalThis.fetch };
}

const snap = (data: Record<string, unknown> | undefined) => ({ exists: data !== undefined, data: () => data });

function event(before?: Record<string, unknown>, after?: Record<string, unknown>, time = "2026-12-06T10:00:00.000Z"): WrittenEvent {
    return {
        id: "evt-1",
        time,
        project: "demo-p",
        database: "(default)",
        document: "orders/o1",
        params: { documentId: "o1" },
        data: { before: snap(before), after: snap(after) },
    };
}

const SECRET_URL = "https://hooks.example.test/T000/B000/secret-token";

function config(over: Partial<Parameters<typeof configFromValues>[0]> = {}): Config {
    return configFromValues({
        collectionPath: "orders",
        webhookUrl: SECRET_URL,
        events: ["created", "updated", "deleted"],
        format: "json",
        messageTemplate: "",
        watchFields: [],
        includeBefore: false,
        signingSecret: "none",
        maxEventAgeMinutes: 60,
        ...over,
    });
}

async function run(ev: WrittenEvent, cfg: Config, answer: number | Error = 200, allowHttp = false) {
    const f = fakeFetch(answer);
    const m = memoryLog();
    const result = handleChange(ev, cfg, { fetch: f.fetch, now: () => NOW, log: m.log, allowHttp });
    return { result, calls: f.calls, lines: m.lines };
}

describe("handleChange", () => {
    it("posts the JSON body with the kit's headers", async () => {
        const r = await run(event(undefined, { a: 1 }), config());
        expect(await r.result).toEqual({ result: "sent", status: 200 });
        expect(r.calls).toHaveLength(1);
        const headers = r.calls[0]!.init.headers as Record<string, string>;
        expect(headers).toEqual({
            "Content-Type": "application/json",
            "User-Agent": `fuego-kit-firestore-webhook/${VERSION}`,
            "X-Fuego-Event-Id": "evt-1",
        });
        expect(JSON.parse(r.calls[0]!.init.body as string)).toMatchObject({ type: "created", document: "orders/o1", after: { a: 1 } });
    });
    it("signs the exact body it sends", async () => {
        const r = await run(event({ a: 1 }, { a: 2 }), config({ signingSecret: "whsec_test\n" }));
        await r.result;
        const init = r.calls[0]!.init;
        const header = (init.headers as Record<string, string>)["X-Fuego-Signature"]!;
        const [, t, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header)!;
        expect(Number(t)).toBe(Math.floor(NOW / 1000));
        expect(v1).toBe(createHmac("sha256", "whsec_test").update(`${t}.${init.body as string}`).digest("hex"));
    });
    it("sends Slack and Discord messages", async () => {
        const slack = await run(event(undefined, { title: "<b>" }), config({ format: "slack", messageTemplate: "New: {{after.title}}" }));
        await slack.result;
        expect(JSON.parse(slack.calls[0]!.init.body as string)).toEqual({ text: "New: &lt;b&gt;" });
        const discord = await run(event({ a: 1 }, undefined), config({ format: "discord" }));
        await discord.result;
        expect(JSON.parse(discord.calls[0]!.init.body as string)).toEqual({
            content: "Document deleted: `orders/o1`",
            allowed_mentions: { parse: [] },
        });
    });
    it("drops an event older than MAX_EVENT_AGE_MINUTES with a warning", async () => {
        const r = await run(event(undefined, { a: 1 }, "2026-12-06T08:00:00.000Z"), config());
        expect(await r.result).toEqual({ result: "skipped", reason: "too_old" });
        expect(r.calls).toHaveLength(0);
        expect(r.lines.map((l) => l.level)).toEqual(["warn"]);
        const noCut = await run(event(undefined, { a: 1 }, "2020-01-01T00:00:00.000Z"), config({ maxEventAgeMinutes: 0 }));
        expect((await noCut.result).result).toBe("sent");
    });
    it("applies EVENTS and WATCH_FIELDS", async () => {
        const ev = await run(event(undefined, { a: 1 }), config({ events: ["deleted"] }));
        expect(await ev.result).toEqual({ result: "skipped", reason: "filtered" });
        const watch = await run(event({ a: 1, b: 1 }, { a: 2, b: 1 }), config({ watchFields: ["b"] }));
        expect(await watch.result).toEqual({ result: "skipped", reason: "filtered" });
        expect(watch.calls).toHaveLength(0);
    });
    it("throws on a delivery to retry, without the URL", async () => {
        for (const answer of [500, 429, 408, new TypeError("fetch failed")]) {
            const r = await run(event(undefined, { a: 1 }), config(), answer);
            await expect(r.result).rejects.toThrow(/retrying/);
            await r.result.catch((e: Error) => expect(e.message).not.toContain("example.test"));
        }
    });
    it("logs and drops another 4xx, with the status and never the URL or the document", async () => {
        const r = await run(event(undefined, { secretField: "private" }), config(), 404);
        expect(await r.result).toEqual({ result: "dropped", reason: "refused", status: 404 });
        const err = r.lines.find((l) => l.level === "error")!;
        expect(err.fields).toMatchObject({ status: 404, eventId: "evt-1", kit: "firestore-webhook", instance: "test" });
        const all = JSON.stringify(r.lines);
        expect(all).not.toContain("example.test");
        expect(all).not.toContain("private");
    });
    it("refuses a URL that is not https before any request", async () => {
        const r = await run(event(undefined, { a: 1 }), config({ webhookUrl: "http://hooks.example.test/x" }));
        expect(await r.result).toEqual({ result: "dropped", reason: "config:WEBHOOK_URL:not_https" });
        expect(r.calls).toHaveLength(0);
        expect(JSON.stringify(r.lines)).not.toContain("example.test");
        const emulator = await run(event(undefined, { a: 1 }), config({ webhookUrl: "http://127.0.0.1:9/x" }), 200, true);
        expect((await emulator.result).result).toBe("sent");
    });
    it("refuses an invalid collection path or watched field", async () => {
        expect(await (await run(event(undefined, { a: 1 }), config({ collectionPath: "users/{uid}" }))).result).toEqual({
            result: "dropped",
            reason: "config:COLLECTION_PATH:not_a_collection",
        });
        expect((await (await run(event(undefined, { a: 1 }), config({ collectionPath: "a/{documentId}/b" }))).result)).toMatchObject({
            reason: "config:COLLECTION_PATH:invalid",
        });
        expect((await (await run(event(undefined, { a: 1 }), config({ watchFields: ["a..b"] }))).result)).toMatchObject({
            reason: "config:WATCH_FIELDS:invalid",
        });
    });
    it("is the same request when run twice for one event", async () => {
        const a = await run(event({ a: 1 }, { a: 2 }), config({ signingSecret: "s" }));
        const b = await run(event({ a: 1 }, { a: 2 }), config({ signingSecret: "s" }));
        await a.result;
        await b.result;
        expect(a.calls[0]!.init.body).toBe(b.calls[0]!.init.body);
        expect(a.calls[0]!.init.headers).toEqual(b.calls[0]!.init.headers);
    });
});

describe("configFromValues", () => {
    it("normalizes events, format and watched fields", () => {
        const c = config({ events: [" Created ", "bogus"], format: "SLACK", watchFields: [" a ", ""], maxEventAgeMinutes: -5 });
        expect(c.events).toEqual(["created"]);
        expect(c.format).toBe("slack");
        expect(c.watchFields).toEqual(["a"]);
        expect(c.maxEventAgeMinutes).toBe(0);
        expect(config({ format: "xml" }).format).toBe("json");
    });
});

it("VERSION is package.json's version", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(VERSION).toBe(pkg.version);
});

describe("listValue", () => {
    const failing = { name: "EVENTS", value: (): string[] => JSON.parse("created,updated") };
    it("uses the param's own value when it parses", () => {
        expect(listValue({ name: "EVENTS", value: () => ["a"] }, {})).toEqual(["a"]);
    });
    it("reads the emulator's comma-separated form", () => {
        expect(listValue(failing, { EVENTS: "created,updated" })).toEqual(["created", "updated"]);
        expect(listValue(failing, { EVENTS: "" })).toEqual([]);
        expect(listValue(failing, {})).toEqual([]);
    });
});
