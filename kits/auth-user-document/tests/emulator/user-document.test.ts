// Opt-in emulator test (KIT_EMULATOR=1, after `npm run build`): the built kit
// runs in the Functions emulator against the Auth and Firestore emulators.
// A new account gets its document; a document the app wrote first keeps its
// values; a deleted account marks its document (ON_DELETE=mark here; keep and
// delete are covered by the unit tests). The backfill is not run: the
// emulator never runs lifecycle hooks.
//
// It starts its own emulators on its own ports from a throwaway project folder
// under tests/emulator/.work/, so it needs the firebase CLI and Java on PATH.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";

const PROJECT = "demo-fuego-user-document";
const PORTS = { auth: 9382, firestore: 8382, functions: 5382, hub: 4482, logging: 4582 };
const work = fileURLToPath(new URL("./.work/", import.meta.url));
const kitLib = fileURLToPath(new URL("../../lib/index.js", import.meta.url));
const OWNER = { Authorization: "Bearer owner", "Content-Type": "application/json" };
const AUTH = `http://127.0.0.1:${PORTS.auth}/identitytoolkit.googleapis.com/v1`;
const DOCS = `http://127.0.0.1:${PORTS.firestore}/v1/projects/${PROJECT}/databases/(default)/documents`;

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

async function readDoc(uid: string): Promise<Record<string, any> | null> {
    const res = await fetch(`${DOCS}/members/${uid}`, { headers: OWNER });
    return res.status === 404 ? null : ((await res.json()).fields as Record<string, any>);
}

async function createUser(body: object): Promise<string> {
    const res = await fetch(`${AUTH}/projects/${PROJECT}/accounts`, { method: "POST", headers: OWNER, body: JSON.stringify(body) });
    expect(res.ok).toBe(true);
    return (await res.json()).localId;
}

beforeAll(async () => {
    rmSync(work, { recursive: true, force: true });
    mkdirSync(`${work}functions`, { recursive: true });
    writeFileSync(
        `${work}firebase.json`,
        JSON.stringify({
            functions: [{ source: "functions", codebase: "userdoc" }],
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
    writeFileSync(`${work}functions/package.json`, JSON.stringify({ name: "user-document-emulator-test", private: true, main: "index.js", engines: { node: "22" } }));
    writeFileSync(`${work}functions/index.js`, `module.exports = require(${JSON.stringify(kitLib)});\n`);
    writeFileSync(
        `${work}functions/.env`,
        'USERS_COLLECTION=members\nDATABASE=(default)\nDATABASE_REGION=nam5\nFIELDS=email,displayName,providerIds,createdAt\nEXTRA_FIELDS={"role":"user"}\nON_EXISTING=merge-missing\nON_DELETE=mark\nBACKFILL=false\n',
    );
    emulators = spawn("firebase", ["emulators:start", "--project", PROJECT, "--only", "functions,auth,firestore"], {
        cwd: work,
        env: { ...process.env, FIRESTORE_EMULATOR_HOST: undefined, FIREBASE_AUTH_EMULATOR_HOST: undefined, FIREBASE_EMULATOR_HUB: undefined },
        stdio: ["ignore", "pipe", "pipe"],
    });
    emulators.stdout!.on("data", (d) => (output += d));
    emulators.stderr!.on("data", (d) => (output += d));
    await waitFor(() => output.includes("All emulators ready"), 120_000, "the emulators");
}, 150_000);

afterAll(async () => {
    if (emulators && emulators.exitCode === null) {
        emulators.kill("SIGINT");
        await new Promise((r) => emulators.once("exit", r));
    }
    rmSync(work, { recursive: true, force: true });
}, 60_000);

it("creates the document of a new account", async () => {
    const uid = await createUser({ email: "ada@example.com", password: "secret123", displayName: "Ada" });
    await waitFor(async () => (await readDoc(uid)) !== null, 60_000, "the document");
    const doc = (await readDoc(uid))!;
    expect(doc.uid).toEqual({ stringValue: uid });
    expect(doc.email).toEqual({ stringValue: "ada@example.com" });
    expect(doc.displayName).toEqual({ stringValue: "Ada" });
    expect(doc.role).toEqual({ stringValue: "user" });
    expect(doc.providerIds.arrayValue.values).toEqual([{ stringValue: "password" }]);
    expect(doc.createdAt.timestampValue).toBeTruthy();
}, 90_000);

it("creates the document of an anonymous account, with no providers", async () => {
    const res = await fetch(`${AUTH}/accounts:signUp?key=fake`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    const uid = (await res.json()).localId as string;
    await waitFor(async () => (await readDoc(uid)) !== null, 60_000, "the anonymous document");
    const doc = (await readDoc(uid))!;
    expect(doc.email).toBeUndefined();
    expect(doc.providerIds.arrayValue.values ?? []).toEqual([]);
}, 90_000);

it("keeps what the app wrote first and adds the missing fields", async () => {
    const uid = "precreated1";
    const put = await fetch(`${DOCS}/members/${uid}`, {
        method: "PATCH",
        headers: OWNER,
        body: JSON.stringify({ fields: { role: { stringValue: "admin" }, displayName: { stringValue: "Chosen" } } }),
    });
    expect(put.ok).toBe(true);
    await createUser({ localId: uid, email: "bob@example.com", displayName: "Bob" });
    await waitFor(async () => (await readDoc(uid))?.email !== undefined, 60_000, "the merge");
    const doc = (await readDoc(uid))!;
    expect(doc.role).toEqual({ stringValue: "admin" });
    expect(doc.displayName).toEqual({ stringValue: "Chosen" });
    expect(doc.email).toEqual({ stringValue: "bob@example.com" });
}, 90_000);

it("marks the document of a deleted account", async () => {
    const uid = await createUser({ email: "carl@example.com" });
    await waitFor(async () => (await readDoc(uid)) !== null, 60_000, "the document");
    const del = await fetch(`${AUTH}/projects/${PROJECT}/accounts:delete`, { method: "POST", headers: OWNER, body: JSON.stringify({ localId: uid }) });
    expect(del.ok).toBe(true);
    await waitFor(async () => (await readDoc(uid))?.deletedAt !== undefined, 60_000, "deletedAt");
    expect((await readDoc(uid))!.email).toEqual({ stringValue: "carl@example.com" });
}, 90_000);
