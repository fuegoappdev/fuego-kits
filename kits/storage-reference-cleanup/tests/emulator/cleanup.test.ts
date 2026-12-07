// Opt-in emulator test (KIT_EMULATOR=1, after `npm run build`): the built kit
// runs in the Functions emulator against the Firestore and Storage emulators.
// Six files are uploaded, a document references two of them and owns a
// folder; deleting the document must delete exactly those (enforce), or
// nothing while saying what it would delete (simulate).
//
// It starts its own emulators on its own ports from a throwaway project folder
// under tests/emulator/.work/, and gives them a TMPDIR of their own: a Storage
// emulator deletes `$TMPDIR/firebase/storage/blobs` when it stops, the files of
// every other Storage emulator using that TMPDIR included. The folder is a
// fresh one under /tmp: the Functions emulator puts a Unix socket in TMPDIR,
// and a socket path longer than 104 bytes (macOS) fails to listen.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";

const PROJECT = "demo-fuego-refs";
const BUCKET = `${PROJECT}.firebasestorage.app`;
const PORTS = { firestore: 8386, functions: 5386, storage: 9386, hub: 4486, logging: 4586 };
const work = fileURLToPath(new URL("./.work/", import.meta.url));
const kitLib = fileURLToPath(new URL("../../lib/index.js", import.meta.url));
const OWNER = { Authorization: "Bearer owner" };

const FILES = ["refs/a.png", "refs/b.png", "refs/c.png", "posts/p1/x.png", "posts/p1/sub/y.png", "posts/p10/z.png"];

let emulators: ChildProcess | undefined;
let tmp = "";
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

async function start(mode: "simulate" | "enforce"): Promise<void> {
    rmSync(work, { recursive: true, force: true });
    mkdirSync(`${work}functions`, { recursive: true });
    tmp = mkdtempSync("/tmp/fuego-kit-refs-");
    writeFileSync(
        `${work}firebase.json`,
        JSON.stringify({
            functions: [{ source: "functions", codebase: "refs" }],
            storage: { rules: "storage.rules" },
            emulators: {
                firestore: { port: PORTS.firestore },
                functions: { port: PORTS.functions },
                storage: { port: PORTS.storage },
                hub: { port: PORTS.hub },
                logging: { port: PORTS.logging },
                ui: { enabled: false },
                singleProjectMode: true,
            },
        }),
    );
    writeFileSync(`${work}storage.rules`, "rules_version = '2';\nservice firebase.storage { match /b/{bucket}/o { match /{all=**} { allow read, write: if false; } } }\n");
    // The Functions emulator wraps firebase-admin's initializeApp (emulator
    // hosts, the default app) only when the functions folder's package.json
    // names it; without it the kit's initializeApp() goes to another copy and
    // getStorage() finds no default app. Both resolve from the workspace.
    writeFileSync(
        `${work}functions/package.json`,
        JSON.stringify({
            name: "refs-emulator-test",
            private: true,
            main: "index.js",
            engines: { node: "22" },
            dependencies: { "firebase-admin": "*", "firebase-functions": "*" },
        }),
    );
    writeFileSync(`${work}functions/index.js`, `module.exports = require(${JSON.stringify(kitLib)});\n`);
    writeFileSync(
        `${work}functions/.env`,
        [
            "COLLECTION_PATH=posts",
            "DATABASE=(default)",
            "DATABASE_REGION=nam5",
            `BUCKET=${BUCKET}`,
            "FILE_FIELDS=photo,gallery",
            "PREFIX_TEMPLATE=posts/{documentId}/",
            "ALLOWED_PREFIX=",
            "ON_UPDATE=false",
            `MODE=${mode}`,
            "MAX_OBJECTS_PER_DOCUMENT=1000",
            "",
        ].join("\n"),
    );
    output = "";
    emulators = spawn("firebase", ["emulators:start", "--project", PROJECT, "--only", "functions,firestore,storage"], {
        cwd: work,
        env: {
            ...process.env,
            TMPDIR: tmp,
            FIRESTORE_EMULATOR_HOST: undefined,
            STORAGE_EMULATOR_HOST: undefined,
            FIREBASE_STORAGE_EMULATOR_HOST: undefined,
            FIREBASE_EMULATOR_HUB: undefined,
        },
        stdio: ["ignore", "pipe", "pipe"],
    });
    emulators.stdout!.on("data", (d) => (output += d));
    emulators.stderr!.on("data", (d) => (output += d));
    await waitFor(() => output.includes("All emulators ready"), 120_000, "the emulators");
    await waitFor(() => /firestore function initialized.*onDeleted|onDeleted.*initialized/is.test(output), 60_000, "the function");
}

afterEach(async () => {
    if (emulators && emulators.exitCode === null) {
        emulators.kill("SIGINT");
        await new Promise((r) => emulators!.once("exit", r));
    }
    emulators = undefined;
    rmSync(work, { recursive: true, force: true });
    if (tmp) rmSync(tmp, { recursive: true, force: true });
}, 60_000);

async function upload(name: string): Promise<void> {
    const url = `http://127.0.0.1:${PORTS.storage}/upload/storage/v1/b/${BUCKET}/o?uploadType=media&name=${encodeURIComponent(name)}`;
    const res = await fetch(url, { method: "POST", headers: { ...OWNER, "Content-Type": "image/png" }, body: "png" });
    expect(res.ok, await res.text()).toBe(true);
}

async function listed(): Promise<string[]> {
    const res = await fetch(`http://127.0.0.1:${PORTS.storage}/storage/v1/b/${BUCKET}/o`, { headers: OWNER });
    const body = (await res.json()) as { items?: Array<{ name: string }> };
    return (body.items ?? []).map((i) => i.name).sort();
}

const DOC = () => `http://127.0.0.1:${PORTS.firestore}/v1/projects/${PROJECT}/databases/(default)/documents/posts/p1`;

async function createAndDeleteDocument(): Promise<void> {
    for (const f of FILES) await upload(f);
    expect(await listed()).toEqual([...FILES].sort());
    const fields = {
        photo: { stringValue: `gs://${BUCKET}/refs/a.png` },
        gallery: {
            arrayValue: {
                values: [{ stringValue: `http://127.0.0.1:${PORTS.storage}/v0/b/${BUCKET}/o/refs%2Fb.png?alt=media&token=t` }, { stringValue: "gs://another-bucket/refs/c.png" }],
            },
        },
        title: { stringValue: "refs/c.png" },
    };
    const put = await fetch(DOC(), { method: "PATCH", headers: { ...OWNER, "Content-Type": "application/json" }, body: JSON.stringify({ fields }) });
    expect(put.ok).toBe(true);
    expect((await fetch(DOC(), { method: "DELETE", headers: OWNER })).ok).toBe(true);
}

it("enforce deletes the two referenced files and the document's folder, nothing else", async () => {
    await start("enforce");
    await createAndDeleteDocument();
    await waitFor(async () => (await listed()).length === 2, 60_000, "the deletions");
    await waitFor(() => output.includes("folder is done"), 30_000, "the folder log");
    expect(await listed()).toEqual(["posts/p10/z.png", "refs/c.png"]);
}, 300_000);

it("simulate says what it would delete and deletes nothing", async () => {
    await start("simulate");
    await createAndDeleteDocument();
    await waitFor(() => output.includes("folder is done (simulated)"), 60_000, "the simulate log");
    expect(output).toContain("[simulate] Would delete the referenced files.");
    expect(output).toContain("[simulate] Would delete a page of the document's folder.");
    expect(await listed()).toEqual([...FILES].sort());
}, 300_000);
