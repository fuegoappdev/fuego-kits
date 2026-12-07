// Opt-in emulator test (KIT_EMULATOR=1, after `npm run build`): the built kit
// runs in the Functions emulator against the Firestore emulator, and a local
// HTTP server stands in for Meilisearch (MEILISEARCH_HOST is a param, so no
// test seam is needed). A create, an update and a delete of a document reach
// the index as the extension sent them: added with _firestore_id as primary
// key, added again, deleted by id; the API key is sent and never logged.
//
// It starts its own emulators on its own ports from a throwaway project folder
// under tests/emulator/.work/ (inside the kit, so the function resolves its
// dependencies from the workspace), so it needs the firebase CLI and Java on
// PATH and nothing else.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";

const PROJECT = "demo-fuego-meilisearch";
const PORTS = { firestore: 8412, functions: 5412, hub: 4512, logging: 4612 };
const TOKEN = "meili-emulator-key";
const work = fileURLToPath(new URL("./.work/", import.meta.url));
const kitLib = fileURLToPath(new URL("../../lib/index.js", import.meta.url));

type Received = { method: string; url: string; headers: IncomingHttpHeaders; body: unknown };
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

const doc = `http://127.0.0.1:${PORTS.firestore}/v1/projects/${PROJECT}/databases/(default)/documents/movies/m1`;
const headers = { "Content-Type": "application/json", Authorization: "Bearer owner" };

beforeAll(async () => {
    server = createServer((req, res) => {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
            received.push({ method: req.method!, url: req.url!, headers: req.headers, body: body ? JSON.parse(body) : undefined });
            res.writeHead(202, { "Content-Type": "application/json" }).end(
                JSON.stringify({ taskUid: received.length, indexUid: "movies_index", status: "enqueued", type: "documentAdditionOrUpdate", enqueuedAt: new Date().toISOString() }),
            );
        });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;

    rmSync(work, { recursive: true, force: true });
    mkdirSync(`${work}functions`, { recursive: true });
    writeFileSync(
        `${work}firebase.json`,
        JSON.stringify({
            functions: [{ source: "functions", codebase: "meili" }],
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
        JSON.stringify({ name: "meilisearch-emulator-test", private: true, main: "index.js", engines: { node: "22" } }),
    );
    writeFileSync(`${work}functions/index.js`, `module.exports = require(${JSON.stringify(kitLib)});\n`);
    writeFileSync(
        `${work}functions/.env`,
        [
            "COLLECTION_PATH=movies",
            "MEILISEARCH_FIELDS_TO_INDEX=",
            "MEILISEARCH_INDEX_NAME=movies_index",
            `MEILISEARCH_HOST=http://127.0.0.1:${port}`,
            "",
        ].join("\n"),
    );
    writeFileSync(`${work}functions/.secret.local`, `MEILISEARCH_API_KEY=${TOKEN}\n`);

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

it("adds a new document, adds it again on update and deletes it", async () => {
    const write = (f: object) => fetch(doc, { method: "PATCH", headers, body: JSON.stringify({ fields: f }) });

    expect((await write({ title: { stringValue: "Dune" }, year: { integerValue: "1965" }, _geo: { geoPointValue: { latitude: 1.5, longitude: 2.5 } } })).ok).toBe(true);
    await waitFor(() => received.length === 1, 60_000, "the addition");
    expect(received[0]).toMatchObject({
        method: "POST",
        url: "/indexes/movies_index/documents?primaryKey=_firestore_id",
        body: [{ _firestore_id: "m1", title: "Dune", year: 1965, _geo: { lat: 1.5, lng: 2.5 } }],
    });
    expect(received[0]!.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(received[0]!.headers["x-meilisearch-client"]).toContain("Meilisearch Firebase (v0.4.0)");

    expect((await write({ title: { stringValue: "Dune Messiah" } })).ok).toBe(true);
    await waitFor(() => received.length === 2, 60_000, "the update");
    expect(received[1]).toMatchObject({ method: "POST", url: "/indexes/movies_index/documents", body: [{ _firestore_id: "m1", title: "Dune Messiah" }] });

    expect((await fetch(doc, { method: "DELETE", headers })).ok).toBe(true);
    await waitFor(() => received.length === 3, 60_000, "the deletion");
    expect(received[2]).toMatchObject({ method: "DELETE", url: "/indexes/movies_index/documents/m1" });

    await waitFor(() => output.includes("Completed execution of extension"), 10_000, "the logs");
    expect(output).toContain("Started execution of extension with configuration");
    expect(output).toContain("********");
    expect(output).not.toContain(TOKEN);
}, 200_000);
