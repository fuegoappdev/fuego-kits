// Opt-in emulator test (KIT_EMULATOR=1, after `npm run build`): the built kit
// runs in the Functions emulator against the Firestore emulator, and a local
// HTTP server stands in for Bitly (FUEGO_KIT_BITLY_API_URL, honoured only
// because the emulator sets FUNCTIONS_EMULATOR). A document created with a URL
// gets its short URL once; changing the URL shortens it again; removing it
// removes the short URL.
//
// It starts its own emulators on its own ports from a throwaway project folder
// under tests/emulator/.work/ (inside the kit, so the function resolves
// firebase-functions from the workspace), so it needs the firebase CLI and
// Java on PATH and nothing else.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";

const PROJECT = "demo-fuego-shorten-urls";
const PORTS = { firestore: 8397, functions: 5397, hub: 4497, logging: 4597 };
const TOKEN = "bitly-emulator-token";
const work = fileURLToPath(new URL("./.work/", import.meta.url));
const kitLib = fileURLToPath(new URL("../../lib/index.js", import.meta.url));

type Received = { headers: IncomingHttpHeaders; body: { long_url: string } };
const received: Received[] = [];
let server: Server;
let emulators: ChildProcess;
let output = "";

function waitFor(check: () => boolean | Promise<boolean>, ms: number, what: string): Promise<void> {
    const until = Date.now() + ms;
    return new Promise((resolve, reject) => {
        const tick = async () => {
            if (await check()) return resolve();
            if (Date.now() > until) return reject(new Error(`timed out waiting for ${what}\n${output.slice(-4000)}`));
            setTimeout(tick, 250);
        };
        void tick();
    });
}

const doc = `http://127.0.0.1:${PORTS.firestore}/v1/projects/${PROJECT}/databases/(default)/documents/links/l1`;
const headers = { "Content-Type": "application/json", Authorization: "Bearer owner" };

async function fields(): Promise<Record<string, { stringValue?: string }>> {
    const res = await fetch(doc, { headers });
    return res.ok ? ((await res.json()) as { fields?: Record<string, { stringValue?: string }> }).fields ?? {} : {};
}

beforeAll(async () => {
    server = createServer((req, res) => {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
            const parsed = JSON.parse(body) as { long_url: string };
            received.push({ headers: req.headers, body: parsed });
            res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ link: `https://bit.ly/fake${received.length}` }));
        });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;

    rmSync(work, { recursive: true, force: true });
    mkdirSync(`${work}functions`, { recursive: true });
    writeFileSync(
        `${work}firebase.json`,
        JSON.stringify({
            functions: [{ source: "functions", codebase: "shorten" }],
            emulators: {
                firestore: { port: PORTS.firestore },
                functions: { port: PORTS.functions },
                hub: { port: PORTS.hub },
                logging: { port: PORTS.logging },
                ui: { enabled: false },
                singleProjectMode: true,
            },
        }),
    );
    writeFileSync(
        `${work}functions/package.json`,
        JSON.stringify({ name: "shorten-emulator-test", private: true, main: "index.js", engines: { node: "22" } }),
    );
    writeFileSync(`${work}functions/index.js`, `module.exports = require(${JSON.stringify(kitLib)});\n`);
    writeFileSync(
        `${work}functions/.env`,
        [
            "COLLECTION_PATH=links",
            "URL_FIELD_NAME=url",
            "SHORT_URL_FIELD_NAME=shortUrl",
            "DATABASE=(default)",
            "DATABASE_REGION=nam5",
            `FUEGO_KIT_BITLY_API_URL=http://127.0.0.1:${port}/v4/bitlinks`,
            "",
        ].join("\n"),
    );
    writeFileSync(`${work}functions/.secret.local`, `BITLY_ACCESS_TOKEN=${TOKEN}\n`);

    emulators = spawn("firebase", ["emulators:start", "--project", PROJECT, "--only", "functions,firestore"], {
        cwd: work,
        env: { ...process.env, FIRESTORE_EMULATOR_HOST: undefined, FIREBASE_EMULATOR_HUB: undefined },
        stdio: ["ignore", "pipe", "pipe"],
    });
    emulators.stdout!.on("data", (d) => (output += d));
    emulators.stderr!.on("data", (d) => (output += d));
    await waitFor(() => output.includes("All emulators ready"), 120_000, "the emulators");
    await waitFor(() => /firestore function initialized/i.test(output), 60_000, "the function");
}, 150_000);

afterAll(async () => {
    if (emulators && emulators.exitCode === null) {
        emulators.kill("SIGINT");
        await new Promise((r) => emulators.once("exit", r));
    }
    server?.close();
    rmSync(work, { recursive: true, force: true });
}, 60_000);

it("shortens a new URL once, a changed URL again, and removes the short URL with the URL", async () => {
    const write = (f: object, mask?: string[]) =>
        fetch(`${doc}${mask ? `?${mask.map((m) => `updateMask.fieldPaths=${m}`).join("&")}` : ""}`, {
            method: "PATCH",
            headers,
            body: JSON.stringify({ fields: f }),
        });

    expect((await write({ url: { stringValue: "https://example.com/first" } })).ok).toBe(true);
    await waitFor(async () => (await fields()).shortUrl?.stringValue === "https://bit.ly/fake1", 60_000, "the first short URL");
    expect(received).toHaveLength(1);
    expect(received[0]!.body).toEqual({ long_url: "https://example.com/first" });
    expect(received[0]!.headers.authorization).toBe(`Bearer ${TOKEN}`);

    // The kit's own write is an update with the URL unchanged: no second call.
    await new Promise((r) => setTimeout(r, 3000));
    expect(received).toHaveLength(1);

    expect((await write({ url: { stringValue: "https://example.com/second" } }, ["url"])).ok).toBe(true);
    await waitFor(async () => (await fields()).shortUrl?.stringValue === "https://bit.ly/fake2", 60_000, "the second short URL");
    expect(received.map((r) => r.body.long_url)).toEqual(["https://example.com/first", "https://example.com/second"]);

    expect((await write({}, ["url"])).ok).toBe(true);
    await waitFor(async () => !("shortUrl" in (await fields())), 60_000, "the short URL removed");
    expect(received).toHaveLength(2);
}, 200_000);
