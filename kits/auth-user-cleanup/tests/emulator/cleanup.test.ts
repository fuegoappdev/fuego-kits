// Runs a whole clean-up against the Auth emulator: 2,500 users of every kind
// and age, seeded through the emulator's import endpoint (which sets the
// creation and last sign-in times; the last refresh time cannot be imported,
// so the anonymous rule falls back to the last sign-in here). The page chain
// runs in this process with a queue that hands each page to the next call.
//
// Run with the emulator job (kits/README.md), or by hand:
//   firebase emulators:exec --config firebase.emulators.json --project demo-fuego-kits \
//     --only auth "KIT_EMULATOR=1 npm exec -w kits/auth-user-cleanup -- vitest run"
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { KitLogger } from "../../../_common/src/log.js";
import { type AuthLike, cleanupPage, type CleanupConfig, type Deps, firstPayload, type PagePayload } from "../../src/lib.js";

const HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const PROJECT = process.env.GCLOUD_PROJECT || "demo-fuego-kits";
const DAY = 86_400_000;
const TOTAL = 2500;

type Kind =
    | "anonOld"
    | "anonRecent"
    | "anonDisabled"
    | "anonProtected"
    | "unverifiedOld"
    | "unverifiedRecent"
    | "verifiedOld"
    | "googleOld";
const KINDS: Kind[] = ["anonOld", "anonRecent", "anonDisabled", "anonProtected", "unverifiedOld", "unverifiedRecent", "verifiedOld", "googleOld"];
const DELETED_KINDS = new Set<Kind>(["anonOld", "unverifiedOld"]);

const uidOf = (i: number) => `u${String(i).padStart(5, "0")}`;
const kindOf = (i: number) => KINDS[i % KINDS.length];

function record(i: number, now: number): Record<string, unknown> {
    const kind = kindOf(i);
    const old = String(now - 100 * DAY);
    const recent = String(now - 2 * DAY);
    const base = { localId: uidOf(i), createdAt: old, lastLoginAt: old };
    switch (kind) {
        case "anonOld":
            return base;
        case "anonRecent":
            return { ...base, lastLoginAt: recent };
        case "anonDisabled":
            return { ...base, disabled: true };
        case "anonProtected":
            return { ...base, customAttributes: JSON.stringify({ keep: true }) };
        case "unverifiedOld":
            return { ...base, email: `${uidOf(i)}@example.com`, rawPassword: "secret123", lastLoginAt: recent };
        case "unverifiedRecent":
            return { ...base, createdAt: recent, lastLoginAt: recent, email: `${uidOf(i)}@example.com`, rawPassword: "secret123" };
        case "verifiedOld":
            return { ...base, email: `${uidOf(i)}@example.com`, emailVerified: true, rawPassword: "secret123" };
        case "googleOld":
            return { ...base, email: `${uidOf(i)}@example.com`, emailVerified: true, providerUserInfo: [{ providerId: "google.com", rawId: `g${i}` }] };
    }
}

async function emulator(path: string, method: string, body?: unknown) {
    const response = await fetch(`http://${HOST}${path}`, {
        method,
        headers: { "content-type": "application/json", authorization: "Bearer owner" },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`${method} ${path}: HTTP ${response.status} ${await response.text()}`);
    return response.json();
}

async function seed(now: number) {
    await emulator(`/emulator/v1/projects/${PROJECT}/accounts`, "DELETE");
    for (let start = 0; start < TOTAL; start += 1000) {
        const users = Array.from({ length: Math.min(1000, TOTAL - start) }, (_, k) => record(start + k, now));
        const result = (await emulator(`/identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:batchCreate`, "POST", { users })) as {
            error?: unknown[];
        };
        expect(result.error ?? []).toEqual([]);
    }
}

function logInto(lines: Array<{ level: string; message: string; fields: Record<string, unknown> }>): KitLogger {
    const at = (level: string) => (message: string, fields: Record<string, unknown> = {}) => lines.push({ level, message, fields });
    return { debug: at("debug"), info: at("info"), warn: at("warn"), error: at("error"), with: () => logInto(lines) };
}

/** Runs every page of one run; returns the log lines. */
async function run(config: CleanupConfig) {
    const lines: Array<{ level: string; message: string; fields: Record<string, unknown> }> = [];
    const queued: PagePayload[] = [];
    const deps: Deps = {
        auth: getAuth() as unknown as AuthLike,
        queue: { async enqueue(data) { queued.push(data); } },
        log: logInto(lines),
        now: () => Date.now(),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    };
    let payload: PagePayload | undefined = firstPayload("emulator", new Date().toISOString());
    while (payload) {
        await cleanupPage(payload, config, deps);
        payload = queued.shift();
    }
    return lines;
}

async function remainingUids(): Promise<Set<string>> {
    const uids = new Set<string>();
    let token: string | undefined;
    do {
        const page = await getAuth().listUsers(1000, token);
        page.users.forEach((u) => uids.add(u.uid));
        token = page.pageToken;
    } while (token);
    return uids;
}

const CONFIG: CleanupConfig = {
    mode: "simulate",
    rules: { anonymousAfterDays: 30, unverifiedAfterDays: 30, inactiveAfterDays: 0, protectClaim: "keep" },
    maxDeletionsPerRun: 5000,
    deleteOneByOne: false,
};

const expectedDeleted = Array.from({ length: TOTAL }, (_, i) => i).filter((i) => DELETED_KINDS.has(kindOf(i)));
const perKind = (kind: Kind) => Array.from({ length: TOTAL }, (_, i) => i).filter((i) => kindOf(i) === kind).length;

describe.skipIf(!HOST)("auth-user-cleanup on the Auth emulator", () => {
    const app = initializeApp({ projectId: PROJECT });

    beforeAll(async () => {
        await seed(Date.now());
    }, 60_000);

    afterAll(async () => {
        await deleteApp(app);
    });

    it("the import gives the timestamps and providers the rules read", async () => {
        const anon = await getAuth().getUser(uidOf(0));
        expect(anon.providerData).toEqual([]);
        expect(Date.now() - Date.parse(anon.metadata.lastSignInTime)).toBeGreaterThan(99 * DAY);
        // The import cannot set it; a token refresh does.
        expect(anon.metadata.lastRefreshTime ?? null).toBeNull();
        const unverified = await getAuth().getUser(uidOf(4));
        expect(unverified.providerData.map((p) => p.providerId)).toEqual(["password"]);
        expect(unverified.emailVerified).toBe(false);
    });

    it("simulate counts every match and deletes nothing", async () => {
        const lines = await run(CONFIG);
        const summary = lines.find((l) => l.message.startsWith("Run finished"));
        expect(summary?.fields).toMatchObject({ matched: expectedDeleted.length, deleted: 0, pages: 3 });
        const byReason = { anonymous: 0, unverified: 0, inactive: 0 };
        for (const line of lines.filter((l) => l.message.startsWith("Page "))) {
            const counts = line.fields.byReason as typeof byReason;
            byReason.anonymous += counts.anonymous;
            byReason.unverified += counts.unverified;
        }
        expect(byReason).toEqual({ anonymous: perKind("anonOld"), unverified: perKind("unverifiedOld"), inactive: 0 });
        expect((await remainingUids()).size).toBe(TOTAL);
    }, 60_000);

    it("enforce in bulk deletes exactly the expected users", async () => {
        const lines = await run({ ...CONFIG, mode: "enforce" });
        expect(lines.filter((l) => l.level === "error" || l.level === "warn")).toEqual([]);
        const left = await remainingUids();
        const expectedLeft = Array.from({ length: TOTAL }, (_, i) => i)
            .filter((i) => !DELETED_KINDS.has(kindOf(i)))
            .map(uidOf);
        expect([...left].sort()).toEqual(expectedLeft);
    }, 60_000);

    it("enforce one by one, capped, deletes the cap and stops", async () => {
        await seed(Date.now());
        const lines = await run({ ...CONFIG, mode: "enforce", deleteOneByOne: true, maxDeletionsPerRun: 25 });
        expect(lines.find((l) => l.level === "error")?.message).toContain("MAX_DELETIONS_PER_RUN");
        expect((await remainingUids()).size).toBe(TOTAL - 25);
    }, 60_000);
});
