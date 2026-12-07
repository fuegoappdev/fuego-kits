import { describe, expect, it } from "vitest";
import { checkUrl, post, TIMEOUT_MS } from "../src/deliver.js";

type Call = { url: string; init: RequestInit };

function fakeFetch(answer: number | Error) {
    const calls: Call[] = [];
    const fetch = async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), init: init ?? {} });
        if (answer instanceof Error) {
            throw answer;
        }
        return new Response(null, { status: answer });
    };
    return { calls, fetch: fetch as typeof globalThis.fetch };
}

const send = (f: typeof globalThis.fetch) => post("https://hooks.example.test/x", "{}", { "Content-Type": "application/json" }, f);

describe("post", () => {
    it("posts the body with the headers, no redirect and a timeout", async () => {
        const { calls, fetch } = fakeFetch(200);
        expect(await send(fetch)).toEqual({ outcome: "ok", status: 200 });
        const init = calls[0]!.init;
        expect(calls[0]!.url).toBe("https://hooks.example.test/x");
        expect(init.method).toBe("POST");
        expect(init.body).toBe("{}");
        expect(init.redirect).toBe("manual");
        expect(init.signal).toBeInstanceOf(AbortSignal);
        expect(TIMEOUT_MS).toBe(10_000);
    });
    it("retries 408, 429 and 5xx", async () => {
        for (const status of [408, 429, 500, 502, 503, 599]) {
            expect(await send(fakeFetch(status).fetch)).toEqual({ outcome: "retry", status });
        }
    });
    it("drops any other 4xx and a redirect", async () => {
        for (const status of [400, 401, 403, 404, 410, 422, 301, 302, 307]) {
            expect(await send(fakeFetch(status).fetch)).toEqual({ outcome: "drop", status });
        }
    });
    it("retries a network error and a timeout, naming only the error kind", async () => {
        const net = Object.assign(new TypeError("fetch failed https://secret.example.test/token"), {
            cause: Object.assign(new Error("getaddrinfo ENOTFOUND secret.example.test"), { code: "ENOTFOUND" }),
        });
        expect(await send(fakeFetch(net).fetch)).toEqual({ outcome: "retry", reason: "network:ENOTFOUND" });
        const timeout = new DOMException("The operation was aborted due to timeout", "TimeoutError");
        expect(await send(fakeFetch(timeout).fetch)).toEqual({ outcome: "retry", reason: "timeout" });
        expect(await send(fakeFetch(new TypeError("x")).fetch)).toEqual({ outcome: "retry", reason: "network:TypeError" });
    });
});

describe("checkUrl", () => {
    it("accepts https only, http on the emulator", () => {
        expect(checkUrl("https://hooks.slack.com/services/x", false)).toBeNull();
        expect(checkUrl(" https://a.test/ ", false)).toBeNull();
        expect(checkUrl("http://a.test/", false)).toBe("not_https");
        expect(checkUrl("http://127.0.0.1:9999/", true)).toBeNull();
        expect(checkUrl("ftp://a.test/", true)).toBe("not_https");
        expect(checkUrl("not a url", false)).toBe("invalid_url");
        expect(checkUrl("", false)).toBe("invalid_url");
    });
});
