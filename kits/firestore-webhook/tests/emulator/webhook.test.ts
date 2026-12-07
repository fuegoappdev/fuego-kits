// Opt-in emulator test (KIT_EMULATOR=1, after `npm run build`): the built kit
// runs in the Functions emulator against the Firestore emulator, and a local
// HTTP server stands in for the endpoint (plain http: is allowed only because
// the emulator sets FUNCTIONS_EMULATOR). A create, an update and a delete must
// arrive as three signed requests.
//
// It starts its own emulators on its own ports from a throwaway project folder
// under tests/emulator/.work/ (inside the kit, so the function resolves
// firebase-functions from the workspace), so it needs the firebase CLI and
// Java on PATH and nothing else.
import { spawn, type ChildProcess } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";

const PROJECT = "demo-fuego-webhook";
const PORTS = { firestore: 8381, functions: 5381, hub: 4481 };
const SECRET = "whsec_emulator";
const work = fileURLToPath(new URL("./.work/", import.meta.url));
const kitLib = fileURLToPath(new URL("../../lib/index.js", import.meta.url));

type Received = { headers: IncomingHttpHeaders; body: string };
const received: Received[] = [];
let server: Server;
let emulators: ChildProcess;
let output = "";

function waitFor(check: () => boolean, ms: number, what: string): Promise<void> {
    const until = Date.now() + ms;
    return new Promise((resolve, reject) => {
        const tick = () => {
            if (check()) return resolve();
            if (Date.now() > until) return reject(new Error(`timed out waiting for ${what}\n${output.slice(-4000)}`));
            setTimeout(tick, 250);
        };
        tick();
    });
}

beforeAll(async () => {
    server = createServer((req, res) => {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
            received.push({ headers: req.headers, body });
            res.writeHead(204).end();
        });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;

    rmSync(work, { recursive: true, force: true });
    mkdirSync(`${work}functions`, { recursive: true });
    writeFileSync(
        `${work}firebase.json`,
        JSON.stringify({
            functions: [{ source: "functions", codebase: "webhook" }],
            emulators: {
                firestore: { port: PORTS.firestore },
                functions: { port: PORTS.functions },
                hub: { port: PORTS.hub },
                ui: { enabled: false },
                logging: { port: 4581 },
                singleProjectMode: true,
            },
        }),
    );
    writeFileSync(
        `${work}functions/package.json`,
        JSON.stringify({ name: "webhook-emulator-test", private: true, main: "index.js", engines: { node: "22" } }),
    );
    writeFileSync(`${work}functions/index.js`, `module.exports = require(${JSON.stringify(kitLib)});\n`);
    writeFileSync(`${work}functions/.env`, "COLLECTION_PATH=users/{uid}/orders\nDATABASE=(default)\nDATABASE_REGION=nam5\nFORMAT=json\nINCLUDE_BEFORE=true\n");
    writeFileSync(`${work}functions/.secret.local`, `WEBHOOK_URL=http://127.0.0.1:${port}/hook\nSIGNING_SECRET=${SECRET}\n`);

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

it("sends a create, an update and a delete as signed requests", async () => {
    const doc = `http://127.0.0.1:${PORTS.firestore}/v1/projects/${PROJECT}/databases/(default)/documents/users/u1/orders/o1`;
    const write = (fields: object) =>
        fetch(doc, { method: "PATCH", headers: { "Content-Type": "application/json", Authorization: "Bearer owner" }, body: JSON.stringify({ fields }) });
    expect((await write({ status: { stringValue: "new" } })).ok).toBe(true);
    await waitFor(() => received.length >= 1, 60_000, "the create");
    expect((await write({ status: { stringValue: "paid" } })).ok).toBe(true);
    await waitFor(() => received.length >= 2, 60_000, "the update");
    expect((await fetch(doc, { method: "DELETE", headers: { Authorization: "Bearer owner" } })).ok).toBe(true);
    await waitFor(() => received.length >= 3, 60_000, "the delete");

    const bodies = received.map((r) => JSON.parse(r.body));
    expect(bodies.map((b) => b.type)).toEqual(["created", "updated", "deleted"]);
    expect(bodies[0]).toMatchObject({ document: "users/u1/orders/o1", params: { uid: "u1", documentId: "o1" }, after: { status: "new" } });
    expect(bodies[1]).toMatchObject({ before: { status: "new" }, after: { status: "paid" }, changedFields: ["status"] });
    expect(bodies[2]).toMatchObject({ after: null, before: { status: "paid" } });
    for (const r of received) {
        const [, t, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(String(r.headers["x-fuego-signature"]))!;
        expect(v1).toBe(createHmac("sha256", SECRET).update(`${t}.${r.body}`).digest("hex"));
        expect(r.headers["x-fuego-event-id"]).toBeTruthy();
        expect(r.headers["user-agent"]).toMatch(/^fuego-kit-firestore-webhook\//);
    }
}, 200_000);
