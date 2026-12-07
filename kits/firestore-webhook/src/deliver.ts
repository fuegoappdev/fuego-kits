// One HTTPS POST and what to do with its answer.
//
// ok: 2xx. retry (the handler throws, Eventarc delivers the event again): a
// network error, the 10 s timeout, 408, 429, 5xx. drop: everything else,
// redirects included (never followed: a redirect would move a signed body
// somewhere the user did not choose). Nothing returned here holds the URL.

export const TIMEOUT_MS = 10_000;

export type Delivery =
    | { outcome: "ok"; status: number }
    | { outcome: "retry"; status: number }
    | { outcome: "retry"; reason: string }
    | { outcome: "drop"; status: number };

export async function post(
    url: string,
    body: string,
    headers: Record<string, string>,
    fetch: typeof globalThis.fetch,
    timeoutMs = TIMEOUT_MS,
): Promise<Delivery> {
    let status: number;
    try {
        const res = await fetch(url.trim(), {
            method: "POST",
            body,
            headers,
            redirect: "manual",
            signal: AbortSignal.timeout(timeoutMs),
        });
        status = res.status;
        // Free the connection; the answer's body is never read or logged.
        await res.body?.cancel().catch(() => undefined);
    } catch (err) {
        return { outcome: "retry", reason: errorKind(err) };
    }
    if (status >= 200 && status < 300) {
        return { outcome: "ok", status };
    }
    if (status === 408 || status === 429 || status >= 500) {
        return { outcome: "retry", status };
    }
    return { outcome: "drop", status };
}

/** The kind of a fetch error, never its message (undici's may hold the host). */
function errorKind(err: unknown): string {
    const e = err as { name?: unknown; cause?: { code?: unknown } };
    if (e?.name === "TimeoutError" || e?.name === "AbortError") {
        return "timeout";
    }
    const code = typeof e?.cause?.code === "string" ? e.cause.code : typeof e?.name === "string" ? e.name : "unknown";
    return `network:${code.replace(/[^A-Za-z0-9_]/g, "")}`;
}

/** Null when the URL may be used; otherwise why not. `http:` only on the emulator. */
export function checkUrl(url: string, allowHttp: boolean): "invalid_url" | "not_https" | null {
    let parsed: URL;
    try {
        parsed = new URL(url.trim());
    } catch {
        return "invalid_url";
    }
    if (parsed.protocol === "https:" || (allowHttp && parsed.protocol === "http:")) {
        return null;
    }
    return "not_https";
}
