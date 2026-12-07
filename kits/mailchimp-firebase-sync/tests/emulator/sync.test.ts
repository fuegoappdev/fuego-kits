// Opt-in emulator test (KIT_EMULATOR=1, after `npm run build`): the built kit
// runs in the Functions emulator against the Auth and Firestore emulators, and
// a local HTTP server stands in for Mailchimp (FUEGO_KIT_MAILCHIMP_API_URL,
// honoured only because the emulator sets FUNCTIONS_EMULATOR). It checks the
// method, path and body of every call: a new user is added to the audience,
// one document drives tags, merge fields (a Timestamp converted to a date) and
// a member event, and a deleted user is removed. Mailchimp's real API is never
// called.
//
// It starts its own emulators on its own ports from a throwaway project folder
// under tests/emulator/.work/, so it needs the firebase CLI and Java on PATH.
import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";

const PROJECT = "demo-fuego-mailchimp";
const PORTS = { auth: 9413, firestore: 8413, functions: 5413, hub: 4513, logging: 4613 };
const API_KEY = "emulatorkey-us1";
const AUDIENCE = "aud1";
const work = fileURLToPath(new URL("./.work/", import.meta.url));
const kitLib = fileURLToPath(new URL("../../lib/index.js", import.meta.url));

type Call = { method: string; path: string; headers: IncomingHttpHeaders; body: unknown };
const calls: Call[] = [];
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

const OWNER = { "Content-Type": "application/json", Authorization: "Bearer owner" };
const AUTH = `http://127.0.0.1:${PORTS.auth}/identitytoolkit.googleapis.com/v1/projects/${PROJECT}`;
const DOCS = `http://127.0.0.1:${PORTS.firestore}/v1/projects/${PROJECT}/databases/(default)/documents`;
const hash = (email: string) => createHash("md5").update(email.toLowerCase()).digest("hex");
const env = (name: string, value: string) => `${name}='${value}'`;

beforeAll(async () => {
    server = createServer((req, res) => {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
            calls.push({ method: req.method!, path: req.url!, headers: req.headers, body: body ? JSON.parse(body) : undefined });
            const answer = req.method === "POST" && req.url === `/3.0/lists/${AUDIENCE}/members` ? { id: "mc-member-1" } : {};
            res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(answer));
        });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;

    rmSync(work, { recursive: true, force: true });
    mkdirSync(`${work}functions`, { recursive: true });
    writeFileSync(
        `${work}firebase.json`,
        JSON.stringify({
            functions: [{ source: "functions", codebase: "mailchimp" }],
            emulators: {
                auth: { port: PORTS.auth },
                firestore: { port: PORTS.firestore },
                functions: { port: PORTS.functions },
                hub: { port: PORTS.hub },
                logging: { port: PORTS.logging },
                ui: { enabled: false },
                singleProjectMode: true,
            },
        }),
    );
    writeFileSync(`${work}functions/package.json`, JSON.stringify({ name: "mailchimp-emulator-test", private: true, main: "index.js", engines: { node: "22" } }));
    writeFileSync(`${work}functions/index.js`, `module.exports = require(${JSON.stringify(kitLib)});\n`);
    writeFileSync(
        `${work}functions/.env`,
        [
            env("MAILCHIMP_API_KEY", API_KEY),
            env("MAILCHIMP_AUDIENCE_ID", AUDIENCE),
            env("MAILCHIMP_RETRY_ATTEMPTS", "0"),
            env("MAILCHIMP_CONTACT_STATUS", "pending"),
            env("MAILCHIMP_MEMBER_TAGS_WATCH_PATH", "registrations"),
            env("MAILCHIMP_MEMBER_TAGS_CONFIG", JSON.stringify({ memberTags: ["tags"], subscriberEmail: "email" })),
            env("MAILCHIMP_MERGE_FIELDS_WATCH_PATH", "registrations"),
            env(
                "MAILCHIMP_MERGE_FIELDS_CONFIG",
                JSON.stringify({
                    mergeFields: { firstName: "FNAME", "address.city": "ADDRESS.city", born: { mailchimpFieldName: "BIRTHDAY", typeConversion: "timestampToDate" } },
                    subscriberEmail: "email",
                }),
            ),
            env("MAILCHIMP_MEMBER_EVENTS_WATCH_PATH", "registrations"),
            env("MAILCHIMP_MEMBER_EVENTS_CONFIG", JSON.stringify({ memberEvents: ["events"], subscriberEmail: "email" })),
            env("DATABASE_REGION", ""),
            env("FUEGO_KIT_MAILCHIMP_API_URL", `http://127.0.0.1:${port}/3.0`),
            "",
        ].join("\n"),
    );

    emulators = spawn("firebase", ["emulators:start", "--project", PROJECT, "--only", "functions,firestore,auth"], {
        cwd: work,
        env: { ...process.env, FIRESTORE_EMULATOR_HOST: undefined, FIREBASE_AUTH_EMULATOR_HOST: undefined, FIREBASE_EMULATOR_HUB: undefined },
        stdio: ["ignore", "pipe", "pipe"],
    });
    emulators.stdout!.on("data", (d) => (output += d));
    emulators.stderr!.on("data", (d) => (output += d));
    await waitFor(() => output.includes("All emulators ready"), 120_000, "the emulators");
    await waitFor(() => (output.match(/function initialized/gi) ?? []).length >= 5, 60_000, "the five functions");
}, 200_000);

afterAll(async () => {
    if (emulators && emulators.exitCode === null) {
        emulators.kill("SIGINT");
        await new Promise((r) => emulators.once("exit", r));
    }
    server?.close();
    rmSync(work, { recursive: true, force: true });
}, 60_000);

const after = (n: number) => waitFor(() => calls.length >= n, 60_000, `${n} Mailchimp calls`);

it("adds a new user, syncs tags, merge fields and events from a document, and removes a deleted user", async () => {
    // The Auth emulator stores the email lowercased.
    const email = "ada@example.com";
    const member = `/3.0/lists/${AUDIENCE}/members/${hash(email)}`;

    // A user without an email is skipped.
    const anon = await fetch(`${AUTH}/accounts`, { method: "POST", headers: OWNER, body: JSON.stringify({}) });
    expect(anon.ok).toBe(true);

    const created = await fetch(`${AUTH}/accounts`, { method: "POST", headers: OWNER, body: JSON.stringify({ email, password: "secret123" }) });
    expect(created.ok).toBe(true);
    const { localId } = (await created.json()) as { localId: string };
    await after(1);
    expect(calls[0]).toMatchObject({ method: "POST", path: `/3.0/lists/${AUDIENCE}/members`, body: { email_address: email, status: "pending" } });
    expect(calls[0]!.headers.authorization).toBe(`Basic ${Buffer.from(`user:${API_KEY}`).toString("base64")}`);

    const written = await fetch(`${DOCS}/registrations?documentId=r1`, {
        method: "POST",
        headers: OWNER,
        body: JSON.stringify({
            fields: {
                email: { stringValue: email },
                firstName: { stringValue: "Ada" },
                address: { mapValue: { fields: { city: { stringValue: "London" } } } },
                born: { timestampValue: "1815-12-10T12:00:00Z" },
                tags: { arrayValue: { values: [{ stringValue: "vip" }] } },
                events: { arrayValue: { values: [{ stringValue: "registered" }] } },
            },
        }),
    });
    expect(written.ok).toBe(true);
    await after(4);
    const byPath = (method: string, path: string) => calls.filter((c) => c.method === method && c.path === path);
    expect(byPath("POST", `${member}/tags`).map((c) => c.body)).toEqual([{ tags: [{ name: "vip", status: "active" }] }]);
    expect(byPath("PUT", member).map((c) => c.body)).toEqual([
        { status_if_new: "pending", email_address: email, merge_fields: { FNAME: "Ada", ADDRESS: { city: "London" }, BIRTHDAY: "1815-12-10" } },
    ]);
    expect(byPath("POST", `${member}/events`).map((c) => c.body)).toEqual([{ name: "registered" }]);

    const deleted = await fetch(`${AUTH}/accounts:delete`, { method: "POST", headers: OWNER, body: JSON.stringify({ localId }) });
    expect(deleted.ok).toBe(true);
    await after(5);
    expect(byPath("DELETE", member)).toHaveLength(1);

    // Nothing else reached Mailchimp (the anonymous user included).
    await new Promise((r) => setTimeout(r, 3000));
    expect(calls).toHaveLength(5);
    expect(output).not.toContain("Error when initializing extension");
}, 300_000);
