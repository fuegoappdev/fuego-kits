import { describe, expect, it } from "vitest";
import type { KitLogger } from "../../_common/src/log.js";
import {
    type AuthLike,
    cleanupPage,
    type CleanupConfig,
    type Deps,
    firstPayload,
    type PagePayload,
    runIdFor,
    SAMPLE_UIDS,
    startRun,
} from "../src/lib.js";
import type { CleanupUser } from "../src/rules.js";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-06T12:00:00Z");
const ago = (days: number) => new Date(NOW - days * DAY).toUTCString();

const anon = (uid: string, days = 100): CleanupUser => ({
    uid,
    emailVerified: false,
    disabled: false,
    providerData: [],
    metadata: { creationTime: ago(days), lastSignInTime: ago(days), lastRefreshTime: ago(days) },
});
const unverified = (uid: string): CleanupUser => ({
    uid,
    email: `${uid}@example.com`,
    emailVerified: false,
    disabled: false,
    providerData: [{ providerId: "password" }],
    metadata: { creationTime: ago(100), lastSignInTime: ago(1), lastRefreshTime: ago(1) },
});
const fresh = (uid: string): CleanupUser => anon(uid, 1);
const many = (n: number, prefix = "a") => Array.from({ length: n }, (_, i) => anon(`${prefix}${String(i).padStart(2, "0")}`));

const CONFIG: CleanupConfig = {
    mode: "simulate",
    rules: { anonymousAfterDays: 30, unverifiedAfterDays: 14, inactiveAfterDays: 0, protectClaim: "" },
    maxDeletionsPerRun: 1000,
    deleteOneByOne: true,
};
const ENFORCE: CleanupConfig = { ...CONFIG, mode: "enforce" };
const BULK: CleanupConfig = { ...ENFORCE, deleteOneByOne: false };
const ALL_OFF: CleanupConfig = { ...CONFIG, rules: { ...CONFIG.rules, anonymousAfterDays: 0, unverifiedAfterDays: 0 } };

interface Line {
    level: string;
    message: string;
    fields: Record<string, unknown>;
}

function recorder(lines: Line[], base: Record<string, unknown> = {}): KitLogger {
    const at = (level: string) => (message: string, fields: Record<string, unknown> = {}) => {
        lines.push({ level, message, fields: { ...base, ...fields } });
    };
    return { debug: at("debug"), info: at("info"), warn: at("warn"), error: at("error"), with: (f) => recorder(lines, { ...base, ...f }) };
}

/** A fake Auth listing by uid order, as Auth does; deleted users disappear from later listings. */
class FakeAuth implements AuthLike {
    users: CleanupUser[];
    deleted: string[] = [];
    singleCalls = 0;
    bulkCalls: string[][] = [];
    listCalls: Array<string | undefined> = [];
    failing = new Set<string>();
    constructor(
        users: CleanupUser[],
        private pageSize = 1000,
    ) {
        this.users = [...users];
    }
    async listUsers(max: number, pageToken?: string) {
        this.listCalls.push(pageToken);
        const size = Math.min(max, this.pageSize);
        const sorted = [...this.users].sort((a, b) => a.uid.localeCompare(b.uid));
        const rest = pageToken ? sorted.filter((u) => u.uid > pageToken) : sorted;
        const page = rest.slice(0, size);
        return { users: page, pageToken: rest.length > size ? page[page.length - 1].uid : undefined };
    }
    async deleteUser(uid: string) {
        this.singleCalls++;
        if (this.failing.has(uid)) throw Object.assign(new Error("boom"), { code: "auth/internal-error" });
        if (!this.users.some((u) => u.uid === uid)) throw Object.assign(new Error("gone"), { code: "auth/user-not-found" });
        this.remove(uid);
    }
    async deleteUsers(uids: string[]) {
        this.bulkCalls.push(uids);
        const errors: Array<{ index: number; error: { code: string } }> = [];
        uids.forEach((uid, index) => {
            if (this.failing.has(uid)) errors.push({ index, error: { code: "auth/internal-error" } });
            else this.remove(uid);
        });
        return { successCount: uids.length - errors.length, failureCount: errors.length, errors };
    }
    private remove(uid: string) {
        this.users = this.users.filter((u) => u.uid !== uid);
        this.deleted.push(uid);
    }
}

function setup(users: CleanupUser[], pageSize = 1000) {
    const auth = new FakeAuth(users, pageSize);
    const lines: Line[] = [];
    const enqueued: Array<{ data: PagePayload; id?: string; delay?: number }> = [];
    const sleeps: number[] = [];
    let clock = NOW;
    const deps: Deps = {
        auth,
        queue: {
            async enqueue(data, options) {
                if (enqueued.some((e) => e.id === options?.id)) {
                    throw Object.assign(new Error("exists"), { code: "functions/task-already-exists" });
                }
                enqueued.push({ data, id: options?.id, delay: options?.scheduleDelaySeconds });
            },
        },
        log: recorder(lines),
        now: () => clock,
        sleep: async (ms) => {
            sleeps.push(ms);
            clock += ms;
        },
    };
    return { auth, lines, enqueued, sleeps, deps };
}

/** Runs the chain from the first page until no page is left. */
async function runAll(config: CleanupConfig, s: ReturnType<typeof setup>, start?: PagePayload) {
    let payload: PagePayload | undefined = start ?? firstPayload("run-1", new Date(NOW).toISOString());
    for (let guard = 0; payload && guard < 100; guard++) {
        const before = s.enqueued.length;
        await cleanupPage(payload, config, s.deps);
        payload = s.enqueued.length > before ? s.enqueued[s.enqueued.length - 1].data : undefined;
    }
}

const summary = (lines: Line[]) => lines.find((l) => l.message.startsWith("Run finished"));
const page0 = () => firstPayload("run-1", "2026-12-06T12:00:00.000Z");

describe("cleanupPage in simulate", () => {
    it("deletes nothing and logs counts per reason", async () => {
        const s = setup([anon("a1"), anon("a2"), unverified("p1"), fresh("f1")]);
        await cleanupPage(page0(), CONFIG, s.deps);
        expect(s.auth.deleted).toEqual([]);
        expect(s.auth.singleCalls + s.auth.bulkCalls.length).toBe(0);
        const page = s.lines.find((l) => l.message.startsWith("Page 0"));
        expect(page?.fields).toMatchObject({ listed: 4, matched: 3, byReason: { anonymous: 2, unverified: 1, inactive: 0 } });
        expect(page?.message).toContain("would delete 3");
        expect(summary(s.lines)?.fields).toMatchObject({ matched: 3, deleted: 0, failed: 0, pages: 1 });
    });

    it("logs at most 20 uids per page and never an email", async () => {
        const s = setup(Array.from({ length: 50 }, (_, i) => unverified(`u${String(i).padStart(2, "0")}`)));
        await cleanupPage(page0(), CONFIG, s.deps);
        const page = s.lines.find((l) => l.message.startsWith("Page 0"));
        expect(page?.fields.sampleUids).toHaveLength(SAMPLE_UIDS);
        expect(SAMPLE_UIDS).toBe(20);
        expect(JSON.stringify(s.lines)).not.toContain("@example.com");
    });

    it("keeps counting past the cap and warns once that enforce would stop", async () => {
        const s = setup(many(30), 10);
        await runAll({ ...CONFIG, maxDeletionsPerRun: 15 }, s);
        expect(s.auth.deleted).toEqual([]);
        expect(summary(s.lines)?.fields).toMatchObject({ matched: 30, pages: 3 });
        expect(s.lines.filter((l) => l.level === "warn" && l.message.includes("MAX_DELETIONS_PER_RUN"))).toHaveLength(1);
    });
});

describe("cleanupPage in enforce, one by one", () => {
    it("deletes exactly the matching users", async () => {
        const s = setup([anon("a1"), unverified("p1"), fresh("f1")]);
        await cleanupPage(page0(), ENFORCE, s.deps);
        expect(s.auth.deleted.sort()).toEqual(["a1", "p1"]);
        expect(s.auth.bulkCalls).toHaveLength(0);
        expect(summary(s.lines)?.fields).toMatchObject({ matched: 2, deleted: 2, failed: 0 });
    });

    it("keeps to 10 deletions per second", async () => {
        const s = setup(many(25));
        await cleanupPage(page0(), ENFORCE, s.deps);
        expect(s.auth.deleted).toHaveLength(25);
        // 25 deletions started 100 ms apart need at least 2.4 s of the fake clock.
        expect(s.sleeps.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(2400);
    });

    it("counts a failed deletion and goes on with the page", async () => {
        const s = setup([anon("a1"), anon("a2"), anon("a3")]);
        s.auth.failing.add("a2");
        await cleanupPage(page0(), ENFORCE, s.deps);
        expect(s.auth.deleted.sort()).toEqual(["a1", "a3"]);
        expect(summary(s.lines)?.fields).toMatchObject({ matched: 3, deleted: 2, failed: 1 });
        expect(s.lines.find((l) => l.level === "warn" && l.fields.uid === "a2")?.fields.code).toBe("auth/internal-error");
    });

    it("chains pages with the next token and the totals", async () => {
        const s = setup(many(25), 10);
        await cleanupPage(page0(), ENFORCE, s.deps);
        expect(s.enqueued).toHaveLength(1);
        expect(s.enqueued[0].data).toEqual({
            runId: "run-1",
            page: 1,
            pageToken: "a09",
            matched: 10,
            deleted: 10,
            failed: 0,
            startedAt: "2026-12-06T12:00:00.000Z",
        });
        expect(s.enqueued[0].id).toBe("run-1-p1");
        expect(s.enqueued[0].delay).toBeUndefined();
        await runAll(ENFORCE, s, s.enqueued[0].data);
        expect(s.auth.users).toHaveLength(0);
        expect(summary(s.lines)?.fields).toMatchObject({ matched: 25, deleted: 25, pages: 3 });
    });

    it("stops the chain at the cap with an error saying how many matched", async () => {
        const s = setup(many(30), 10);
        await runAll({ ...ENFORCE, maxDeletionsPerRun: 15 }, s);
        expect(s.auth.deleted).toHaveLength(15);
        const error = s.lines.find((l) => l.level === "error");
        expect(error?.message).toContain("MAX_DELETIONS_PER_RUN");
        expect(error?.fields).toMatchObject({ deleted: 15, matched: 20, maxDeletionsPerRun: 15 });
        expect(s.enqueued).toHaveLength(1); // page 1 only: page 2 is never enqueued
        expect(summary(s.lines)).toBeUndefined();
    });

    it("stops before listing more when the cap is reached exactly at a page end", async () => {
        const s = setup(many(20), 10);
        await runAll({ ...ENFORCE, maxDeletionsPerRun: 10 }, s);
        expect(s.auth.deleted).toHaveLength(10);
        expect(s.lines.find((l) => l.level === "error")?.message).toContain("MAX_DELETIONS_PER_RUN");
    });

    it("a page delivered twice deletes nothing twice", async () => {
        const s = setup([anon("a1"), anon("a2"), fresh("f1")]);
        await cleanupPage(page0(), ENFORCE, s.deps);
        await cleanupPage(page0(), ENFORCE, s.deps);
        expect(s.auth.deleted.sort()).toEqual(["a1", "a2"]);
        expect(s.lines.filter((l) => l.level === "error" || l.level === "warn")).toHaveLength(0);
    });

    it("a user already gone counts as deleted", async () => {
        const s = setup([anon("a1")]);
        const listed = await s.auth.listUsers(1000);
        s.auth.listUsers = async () => listed; // listed, then deleted by someone else
        s.auth.users = [];
        await cleanupPage(page0(), ENFORCE, s.deps);
        expect(summary(s.lines)?.fields).toMatchObject({ deleted: 1, failed: 0 });
    });

    it("a retried page whose next page is already queued is not an error", async () => {
        const s = setup(many(15), 10);
        await cleanupPage(page0(), CONFIG, s.deps);
        await cleanupPage(page0(), CONFIG, s.deps);
        expect(s.enqueued).toHaveLength(1);
    });
});

describe("cleanupPage in enforce, in bulk", () => {
    it("makes one bulk call per page", async () => {
        const s = setup([anon("a1"), anon("a2"), unverified("p1"), fresh("f1")]);
        await cleanupPage(page0(), BULK, s.deps);
        expect(s.auth.singleCalls).toBe(0);
        expect(s.auth.bulkCalls).toHaveLength(1);
        expect(s.auth.bulkCalls[0].sort()).toEqual(["a1", "a2", "p1"]);
    });

    it("counts the failures the bulk call reports", async () => {
        const s = setup([anon("a1"), anon("a2")]);
        s.auth.failing.add("a1");
        await cleanupPage(page0(), BULK, s.deps);
        expect(summary(s.lines)?.fields).toMatchObject({ deleted: 1, failed: 1 });
    });

    it("makes no call for a page without a match, and spaces pages by a second", async () => {
        const s = setup([...Array.from({ length: 10 }, (_, i) => fresh(`f${i}`)), anon("z1")], 10);
        await cleanupPage(page0(), BULK, s.deps);
        expect(s.auth.bulkCalls).toHaveLength(0);
        expect(s.enqueued[0].delay).toBe(1);
    });

    it("respects the cap", async () => {
        const s = setup(many(30), 10);
        await runAll({ ...BULK, maxDeletionsPerRun: 15 }, s);
        expect(s.auth.deleted).toHaveLength(15);
        expect(s.auth.bulkCalls.map((c) => c.length)).toEqual([10, 5]);
    });
});

describe("cleanupPage with settings that turn it off", () => {
    it("logs nothing to do and lists no users when every rule is off", async () => {
        const s = setup([anon("a1")]);
        await cleanupPage(page0(), ALL_OFF, s.deps);
        expect(s.auth.listCalls).toHaveLength(0);
        expect(s.lines.some((l) => l.message.includes("nothing to do"))).toBe(true);
    });

    it("refuses an INACTIVE_AFTER_DAYS under 90 without listing", async () => {
        const s = setup([anon("a1")]);
        await cleanupPage(page0(), { ...CONFIG, rules: { ...CONFIG.rules, inactiveAfterDays: 30 } }, s.deps);
        expect(s.auth.listCalls).toHaveLength(0);
        expect(s.lines.find((l) => l.level === "error")?.message).toContain("INACTIVE_AFTER_DAYS");
    });
});

describe("startRun", () => {
    const at = "2026-12-06T03:00:00.000Z";

    it("enqueues the first page with an id from the schedule time, and lists nobody", async () => {
        const s = setup([anon("a1")]);
        await startRun(at, CONFIG, s.deps);
        expect(s.enqueued).toHaveLength(1);
        expect(s.enqueued[0].data).toMatchObject({ page: 0, pageToken: null, matched: 0, deleted: 0, failed: 0, startedAt: at });
        expect(s.enqueued[0].id).toBe(`${runIdFor(at)}-p0`);
        expect(s.auth.listCalls).toHaveLength(0);
    });

    it("a duplicate schedule delivery starts no second run", async () => {
        const s = setup([]);
        await startRun(at, CONFIG, s.deps);
        await startRun(at, CONFIG, s.deps);
        expect(s.enqueued).toHaveLength(1);
        expect(s.lines.some((l) => l.message.includes("already started"))).toBe(true);
    });

    it("starts nothing when every rule is off", async () => {
        const s = setup([]);
        await startRun(at, ALL_OFF, s.deps);
        expect(s.enqueued).toHaveLength(0);
        expect(s.lines.some((l) => l.message.includes("nothing to do"))).toBe(true);
    });

    it("starts nothing on a bad setting", async () => {
        const s = setup([]);
        await startRun(at, { ...CONFIG, rules: { ...CONFIG.rules, inactiveAfterDays: 10 } }, s.deps);
        expect(s.enqueued).toHaveLength(0);
        expect(s.lines.find((l) => l.level === "error")).toBeDefined();
    });

    it("refuses a cap below 1", async () => {
        const s = setup([]);
        await startRun(at, { ...CONFIG, maxDeletionsPerRun: 0 }, s.deps);
        expect(s.enqueued).toHaveLength(0);
        expect(s.lines.find((l) => l.level === "error")?.message).toContain("MAX_DELETIONS_PER_RUN");
    });

    it("run ids are safe task ids", () => {
        expect(runIdFor(at)).toMatch(/^[A-Za-z0-9_-]+$/);
    });
});
