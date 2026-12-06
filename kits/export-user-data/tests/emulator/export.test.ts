// Opt-in emulator test (KIT_EMULATOR=1, after `npm run build`): the built kit
// runs in the Functions emulator with the Auth, Firestore, Realtime Database,
// Storage and Cloud Tasks emulators. Two users get data in all four; user A
// calls requestExport, the zip it gets holds A's data and nothing of B's; a
// second call inside the interval is refused; an admin request (a document
// with just a uid) exports B.
//
// It starts its own emulators on its own ports from a throwaway project
// folder under tests/emulator/.work/ (inside the kit, so the functions resolve
// firebase-functions from the workspace), with a TMPDIR of its own: the
// Storage emulator deletes $TMPDIR/firebase/storage/blobs when it stops,
// every other Storage emulator's files included (a short mkdtemp folder: the
// Functions emulator puts its worker sockets there too). It needs the firebase CLI
// and Java on PATH. It runs the zip sink; a one-off run with ZIP=false
// (2026-12-06, firebase-tools 15.34.1) wrote the same 7 files as a folder,
// the Storage file through the server-side copy.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { unzip } from "../fakes.js";

const PROJECT = "demo-fuego-export";
const BUCKET = `${PROJECT}.appspot.com`;
const PORTS = { functions: 5389, firestore: 8389, auth: 9389, database: 9489, storage: 9289, tasks: 9589, hub: 4489, logging: 4589 };
const H = (p: number) => `http://127.0.0.1:${p}`;
const OWNER = { Authorization: "Bearer owner" };
const work = fileURLToPath(new URL("./.work/", import.meta.url));
const kitLib = fileURLToPath(new URL("../../lib/index.js", import.meta.url));
// Short: the Functions emulator puts its worker sockets here (104-byte limit).
const tmp = mkdtempSync(join(tmpdir(), "fx-export-"));
let emulators: ChildProcess;
let output = "";

function waitFor<T>(check: () => Promise<T | undefined> | T | undefined, ms: number, what: string): Promise<T> {
    const until = Date.now() + ms;
    return new Promise((resolve, reject) => {
        const tick = async () => {
            try {
                const v = await check();
                if (v !== undefined && v !== null && v !== false) return resolve(v as T);
            } catch {
                // not yet
            }
            if (Date.now() > until) return reject(new Error(`timed out waiting for ${what}\n${output.slice(-6000)}`));
            setTimeout(tick, 500);
        };
        void tick();
    });
}

async function ok(res: Response): Promise<Response> {
    if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
    return res;
}

async function signUp(email: string): Promise<{ uid: string; idToken: string }> {
    const res = await ok(
        await fetch(`${H(PORTS.auth)}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=any`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email, password: "secret-pass", returnSecureToken: true }),
        }),
    );
    const body = (await res.json()) as { localId: string; idToken: string };
    return { uid: body.localId, idToken: body.idToken };
}

const docUrl = (path: string) => `${H(PORTS.firestore)}/v1/projects/${PROJECT}/databases/(default)/documents/${path}`;

async function putDoc(path: string, fields: Record<string, string>): Promise<void> {
    const body = { fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, { stringValue: v }])) };
    await ok(await fetch(docUrl(path), { method: "PATCH", headers: { "Content-Type": "application/json", ...OWNER }, body: JSON.stringify(body) }));
}

async function getDoc(path: string): Promise<Record<string, { stringValue?: string; integerValue?: string; timestampValue?: string }> | undefined> {
    const res = await fetch(docUrl(path), { headers: OWNER });
    if (res.status === 404) return undefined;
    return ((await (await ok(res)).json()) as { fields: Record<string, { stringValue?: string }> }).fields;
}

// A demo project's default instance in the emulator is <project>.firebaseio.com (adminSdkConfig.js).
async function putRtdb(path: string, value: unknown): Promise<void> {
    await ok(await fetch(`${H(PORTS.database)}/${path}.json?ns=${PROJECT}`, { method: "PUT", headers: OWNER, body: JSON.stringify(value) }));
}

async function putObject(name: string, content: string): Promise<void> {
    await ok(
        await fetch(`${H(PORTS.storage)}/upload/storage/v1/b/${BUCKET}/o?uploadType=media&name=${encodeURIComponent(name)}`, {
            method: "POST",
            headers: { "Content-Type": "text/plain", ...OWNER },
            body: content,
        }),
    );
}

async function getObject(name: string): Promise<Buffer> {
    const res = await ok(await fetch(`${H(PORTS.storage)}/v0/b/${BUCKET}/o/${encodeURIComponent(name)}?alt=media`, { headers: OWNER }));
    return Buffer.from(await res.arrayBuffer());
}

function call(idToken?: string): Promise<Response> {
    return fetch(`${H(PORTS.functions)}/${PROJECT}/us-central1/requestExport`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}) },
        body: JSON.stringify({ data: {} }),
    });
}

const finished = (id: string) => () => getDoc(`user_exports/${id}`).then((f) => (f && ["done", "error"].includes(f.status?.stringValue ?? "") ? f : undefined));

beforeAll(async () => {
    rmSync(work, { recursive: true, force: true });
    mkdirSync(`${work}functions`, { recursive: true });
    writeFileSync(`${work}storage.rules`, "rules_version = '2';\nservice firebase.storage { match /b/{bucket}/o { match /{all=**} { allow read, write: if false; } } }\n");
    writeFileSync(`${work}database.rules.json`, JSON.stringify({ rules: { ".read": false, ".write": false } }));
    writeFileSync(
        `${work}firebase.json`,
        JSON.stringify({
            functions: [{ source: "functions", codebase: "export" }],
            storage: { rules: "storage.rules" },
            database: { rules: "database.rules.json" },
            emulators: {
                functions: { port: PORTS.functions },
                firestore: { port: PORTS.firestore },
                auth: { port: PORTS.auth },
                database: { port: PORTS.database },
                storage: { port: PORTS.storage },
                tasks: { port: PORTS.tasks },
                hub: { port: PORTS.hub },
                logging: { port: PORTS.logging },
                ui: { enabled: false },
                singleProjectMode: true,
            },
        }),
    );
    writeFileSync(`${work}functions/package.json`, JSON.stringify({ name: "export-emulator-test", private: true, main: "index.js", engines: { node: "22" } }));
    writeFileSync(`${work}functions/index.js`, `module.exports = require(${JSON.stringify(kitLib)});\n`);
    writeFileSync(
        `${work}functions/.env`,
        [
            "FIRESTORE_PATHS=users/{UID},users/{UID}/orders",
            "FIRESTORE_QUERIES=comments:authorId",
            "DATABASE=(default)",
            "DATABASE_REGION=us-central1",
            "RTDB_PATHS=profiles/{UID}",
            "STORAGE_PATHS={DEFAULT}/uploads/{UID}",
            "INCLUDE_AUTH_RECORD=true",
            `OUTPUT_BUCKET=${BUCKET}`,
            "OUTPUT_PREFIX=user-exports",
            "ZIP=true",
            "EXPORTS_COLLECTION=user_exports",
            "RETENTION_DAYS=7",
            "MIN_INTERVAL_HOURS=24",
            "ENFORCE_APP_CHECK=false",
            "",
        ].join("\n"),
    );
    emulators = spawn("firebase", ["emulators:start", "--project", PROJECT, "--only", "functions,auth,firestore,database,storage,tasks"], {
        cwd: work,
        env: {
            ...process.env,
            TMPDIR: tmp,
            FIRESTORE_EMULATOR_HOST: undefined,
            FIREBASE_EMULATOR_HUB: undefined,
            FIREBASE_AUTH_EMULATOR_HOST: undefined,
            FIREBASE_DATABASE_EMULATOR_HOST: undefined,
            FIREBASE_STORAGE_EMULATOR_HOST: undefined,
            CLOUD_TASKS_EMULATOR_HOST: undefined,
        },
        stdio: ["ignore", "pipe", "pipe"],
    });
    emulators.stdout!.on("data", (d) => (output += d));
    emulators.stderr!.on("data", (d) => (output += d));
    await waitFor(() => output.includes("All emulators ready"), 180_000, "the emulators");
}, 200_000);

afterAll(async () => {
    if (emulators && emulators.exitCode === null) {
        emulators.kill("SIGINT");
        await new Promise((r) => emulators.once("exit", r));
    }
    rmSync(work, { recursive: true, force: true });
    rmSync(tmp, { recursive: true, force: true });
}, 60_000);

it("exports a user's own data on request, refuses a second request, and serves an admin request", async () => {
    const a = await signUp("a@example.com");
    const b = await signUp("b@example.com");
    for (const [u, tag] of [
        [a.uid, "A"],
        [b.uid, "B"],
    ] as const) {
        await putDoc(`users/${u}`, { name: `user ${tag}` });
        await putDoc(`users/${u}/orders/o1`, { item: `order of ${tag}` });
        await putDoc(`comments/c-${tag}`, { authorId: u, text: `comment of ${tag}` });
        await putRtdb(`profiles/${u}`, { bio: `bio of ${tag}` });
        await putObject(`uploads/${u}/note.txt`, `file of ${tag}`);
    }

    expect((await call()).status).toBe(401);

    const res = await call(a.idToken);
    const body = (await res.json()) as { result: { exportId: string; statusPath: string } };
    expect(res.status, JSON.stringify(body)).toBe(200);
    const { exportId, statusPath } = body.result;
    expect(statusPath).toBe(`user_exports/${exportId}`);

    const status = await waitFor(finished(exportId), 120_000, "the export");
    expect(status.status?.stringValue, status.error?.stringValue).toBe("done");
    expect(status.uid?.stringValue).toBe(a.uid);
    expect(status.storagePath?.stringValue).toBe(`user-exports/${a.uid}/${exportId}.zip`);
    expect(status.expiresAt?.timestampValue).toBeTruthy();

    const entries = await unzip(await getObject(`user-exports/${a.uid}/${exportId}.zip`));
    const names = [...entries.keys()];
    expect(names).toEqual([
        "auth.json",
        `firestore/users/${a.uid}.json`,
        `firestore/users/${a.uid}/orders.ndjson`,
        "firestore/comments.where-authorId.ndjson",
        `database/profiles/${a.uid}.json`,
        `storage/${BUCKET}/uploads/${a.uid}/note.txt`,
        "manifest.json",
    ]);
    const text = (n: string) => entries.get(n)!.toString();
    expect(JSON.parse(text("auth.json"))).toMatchObject({ uid: a.uid, email: "a@example.com" });
    expect(text("auth.json")).not.toMatch(/passwordHash|passwordSalt/);
    expect(JSON.parse(text(`firestore/users/${a.uid}.json`))).toEqual({ path: `users/${a.uid}`, data: { name: "user A" } });
    expect(JSON.parse(text(`firestore/users/${a.uid}/orders.ndjson`))).toEqual({ path: `users/${a.uid}/orders/o1`, data: { item: "order of A" } });
    expect(JSON.parse(text("firestore/comments.where-authorId.ndjson"))).toEqual({ path: "comments/c-A", data: { authorId: a.uid, text: "comment of A" } });
    expect(JSON.parse(text(`database/profiles/${a.uid}.json`))).toEqual({ bio: "bio of A" });
    expect(text(`storage/${BUCKET}/uploads/${a.uid}/note.txt`)).toBe("file of A");
    const manifest = JSON.parse(text("manifest.json"));
    expect(manifest).toMatchObject({ uid: a.uid, exportId, sources: ["auth", "firestore", "database", "storage"], notes: [] });
    for (const content of entries.values()) {
        expect(content.toString()).not.toContain(b.uid);
        expect(content.toString()).not.toMatch(/of B|user B/);
    }

    const again = await call(a.idToken);
    expect(again.status).toBe(429);
    expect(((await again.json()) as { error: { status: string } }).error.status).toBe("RESOURCE_EXHAUSTED");

    // The admin entry point: a document with just a uid.
    await putDoc("user_exports/admin-request-1", { uid: b.uid });
    const adminStatus = await waitFor(finished("admin-request-1"), 120_000, "the admin export");
    expect(adminStatus.status?.stringValue, adminStatus.error?.stringValue).toBe("done");
    expect(adminStatus.requestedBy?.stringValue).toBe("admin");
    const bEntries = await unzip(await getObject(`user-exports/${b.uid}/admin-request-1.zip`));
    expect(bEntries.get(`database/profiles/${b.uid}.json`)?.toString()).toContain("bio of B");
    for (const content of bEntries.values()) {
        expect(content.toString()).not.toContain(a.uid);
    }
}, 400_000);
