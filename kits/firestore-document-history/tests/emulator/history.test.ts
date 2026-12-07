// Opt-in emulator test (KIT_EMULATOR=1, after `npm run build`): the built kit
// runs in the Functions emulator against the Firestore emulator, twice: codebase
// "sub" keeps the history in a subcollection of `users/{uid}`, codebase "col" in
// a top-level `audit` collection for `teams`, both ignoring `updatedAt`.
//
// It starts its own emulators on its own ports from a throwaway project folder
// under tests/emulator/.work/ (inside the kit, so the function resolves
// firebase-functions from the workspace): it needs the firebase CLI and Java.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";

const PROJECT = "demo-fuego-history";
const PORTS = { firestore: 8382, functions: 5382, hub: 4482, logging: 4582 };
const work = fileURLToPath(new URL("./.work/", import.meta.url));
const kitLib = fileURLToPath(new URL("../../lib/index.js", import.meta.url));
const api = `http://127.0.0.1:${PORTS.firestore}/v1/projects/${PROJECT}/databases/(default)/documents`;
const auth = { Authorization: "Bearer owner" };
let emulators: ChildProcess;
let output = "";

function waitFor(check: () => Promise<boolean> | boolean, ms: number, what: string): Promise<void> {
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

// Each codebase runs in its own process with its own .env; the export is
// renamed so the two function ids do not clash in the emulator.
function codebase(name: string, env: string) {
    mkdirSync(`${work}${name}`, { recursive: true });
    writeFileSync(`${work}${name}/package.json`, JSON.stringify({ name: `history-${name}`, private: true, main: "index.js", engines: { node: "22" } }));
    writeFileSync(`${work}${name}/index.js`, `exports.${name}History = require(${JSON.stringify(kitLib)}).recordDocumentChange;\n`);
    writeFileSync(`${work}${name}/.env`, `DATABASE=(default)\nDATABASE_REGION=nam5\nIGNORE_FIELDS=updatedAt\n${env}`);
}

beforeAll(async () => {
    rmSync(work, { recursive: true, force: true });
    mkdirSync(work, { recursive: true });
    writeFileSync(
        `${work}firebase.json`,
        JSON.stringify({
            functions: [
                { source: "sub", codebase: "sub" },
                { source: "col", codebase: "col" },
            ],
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
    codebase("sub", "COLLECTION_PATH=users\nSTORE=before-and-after\n");
    codebase("col", "COLLECTION_PATH=teams\nHISTORY_LOCATION=collection\nHISTORY_NAME=audit\nSTORE=changed-fields\n");
    emulators = spawn("firebase", ["emulators:start", "--project", PROJECT, "--only", "functions,firestore"], {
        cwd: work,
        env: { ...process.env, FIRESTORE_EMULATOR_HOST: undefined, FIREBASE_EMULATOR_HUB: undefined },
        stdio: ["ignore", "pipe", "pipe"],
    });
    emulators.stdout!.on("data", (d) => (output += d));
    emulators.stderr!.on("data", (d) => (output += d));
    await waitFor(() => output.includes("All emulators ready"), 120_000, "the emulators");
    await waitFor(() => (output.match(/firestore function initialized/gi) ?? []).length >= 2, 60_000, "the functions");
}, 150_000);

afterAll(async () => {
    if (emulators && emulators.exitCode === null) {
        emulators.kill("SIGINT");
        await new Promise((r) => emulators.once("exit", r));
    }
    rmSync(work, { recursive: true, force: true });
}, 60_000);

const write = (path: string, fields: object) =>
    fetch(`${api}/${path}`, { method: "PATCH", headers: { "Content-Type": "application/json", ...auth }, body: JSON.stringify({ fields }) });
const remove = (path: string) => fetch(`${api}/${path}`, { method: "DELETE", headers: auth });

type Doc = { name: string; fields: Record<string, any> };
async function list(collection: string): Promise<Doc[]> {
    const res = await fetch(`${api}/${collection}?pageSize=100`, { headers: auth });
    const docs = ((await res.json()) as { documents?: Doc[] }).documents ?? [];
    return docs.sort((a, b) => String(a.fields.at.timestampValue).localeCompare(String(b.fields.at.timestampValue)));
}
const settle = () => new Promise((r) => setTimeout(r, 3000));

async function run(doc: string, history: string) {
    expect((await write(doc, { status: { stringValue: "new" } })).ok).toBe(true);
    await waitFor(async () => (await list(history)).length >= 1, 60_000, "the create");
    expect((await write(doc, { status: { stringValue: "paid" } })).ok).toBe(true);
    await waitFor(async () => (await list(history)).length >= 2, 60_000, "the update");
    expect((await write(doc, { status: { stringValue: "paid" }, updatedAt: { integerValue: "5" } })).ok).toBe(true);
    await settle();
    expect(await list(history)).toHaveLength(2);
    expect((await remove(doc)).ok).toBe(true);
    await waitFor(async () => (await list(history)).length >= 3, 60_000, "the delete");
    await settle();
    const entries = await list(history);
    expect(entries.map((e) => e.fields.type.stringValue)).toEqual(["created", "updated", "deleted"]);
    for (const e of entries) {
        expect(e.name.endsWith(`/${e.fields.eventId.stringValue}`)).toBe(true);
        expect(e.fields.path.stringValue).toBe(doc);
        expect(e.fields.actor.mapValue.fields.type.stringValue).toBeTruthy();
    }
    console.log("actor seen on the emulator:", JSON.stringify(entries[0]!.fields.actor));
    return entries;
}

it("records a create, an update and a delete under the document, not an ignored write", async () => {
    const entries = await run("users/u1", "users/u1/_history");
    expect(entries[1]!.fields.before.mapValue.fields.status.stringValue).toBe("new");
    expect(entries[1]!.fields.after.mapValue.fields.status.stringValue).toBe("paid");
    expect(entries[1]!.fields.changedFields.arrayValue.values).toEqual([{ stringValue: "status" }]);
}, 200_000);

it("records the same in one top-level collection with query fields", async () => {
    const entries = await run("teams/t1", "audit");
    expect(entries[0]!.fields).toMatchObject({ collection: { stringValue: "teams" }, documentId: { stringValue: "t1" } });
    expect(entries[1]!.fields.changes.mapValue.fields.status.stringValue).toBe("paid");
    expect(entries[2]!.fields.removedFields.arrayValue.values.map((v: any) => v.stringValue).sort()).toEqual(["status", "updatedAt"]);
}, 200_000);
