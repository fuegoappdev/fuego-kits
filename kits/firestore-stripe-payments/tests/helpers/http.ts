// A request and a response with the part of Express the webhook handler and
// firebase-functions' HTTPS wrapper use.
export interface FakeResponse {
    statusCode: number;
    body: unknown;
    status(code: number): FakeResponse;
    send(body: unknown): FakeResponse;
    json(body: unknown): FakeResponse;
    /** The body as written (JSON text for json()). */
    _getData(): string;
}

export function fakeRequest(rawBody: string, headers: Record<string, string>) {
    const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    return {
        method: "POST",
        url: "/",
        headers: lower,
        rawBody: Buffer.from(rawBody),
        body: rawBody ? JSON.parse(rawBody) : {},
        header: (name: string) => lower[name.toLowerCase()],
        get: (name: string) => lower[name.toLowerCase()],
    };
}

export function fakeResponse(): FakeResponse {
    let written = "";
    const res: FakeResponse = {
        statusCode: 200,
        body: undefined,
        status(code) {
            res.statusCode = code;
            return res;
        },
        send(body) {
            res.body = body;
            written = typeof body === "string" ? body : JSON.stringify(body);
            return res;
        },
        json(body) {
            res.body = body;
            written = JSON.stringify(body);
            return res;
        },
        _getData: () => written,
    };
    return res;
}
