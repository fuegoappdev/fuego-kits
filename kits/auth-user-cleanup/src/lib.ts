// What a run does, as plain functions over injected clients: what the unit
// tests call. Importing this file has no side effect (it is the package's
// "./lib" export).
//
// A run is a chain of `cleanupPage` tasks. Each lists one page of users (1,000),
// picks the ones a rule matches and deletes them (enforce) or only counts them
// (simulate), then enqueues the next page with the page token and the totals.
// Nothing is stored anywhere else: the cursor travels in the task.
import type { KitLogger } from "../../_common/src/log.js";
import { enforces, type Mode } from "../../_common/src/mode.js";
import { pageTaskId, type TaskQueueLike } from "../../_common/src/tasks.js";
import { type CleanupUser, classify, type Reason, REASONS, type RuleConfig, rulesEnabled, validateRules } from "./rules.js";

/** Users per listUsers call: the Admin SDK's maximum. */
export const PAGE_SIZE = 1000;
/** At most this many uids of a page in its log line. */
export const SAMPLE_UIDS = 20;
/** One-by-one deletions start at least this far apart (10 per second). */
export const DELETE_SPACING_MS = 100;
/** Bulk deletions are limited to 1 call per second by Auth: pages wait this long. */
export const BULK_PAGE_DELAY_SECONDS = 1;

export interface CleanupConfig {
    mode: Mode;
    rules: RuleConfig;
    /** A run deletes at most this many accounts, then stops with an error. */
    maxDeletionsPerRun: number;
    /** true: deleteUser per account (fires the user-deleted event); false: one deleteUsers per page. */
    deleteOneByOne: boolean;
}

/** The task payload: one page of a run, with the run's totals so far. */
export interface PagePayload {
    runId: string;
    /** The page number, from 0. */
    page: number;
    /** listUsers' page token; null on the first page. */
    pageToken: string | null;
    /** Accounts a rule matched on the pages before this one. */
    matched: number;
    deleted: number;
    failed: number;
    /** When the run started (ISO time). */
    startedAt: string;
}

/** The part of firebase-admin's Auth (or TenantAwareAuth) the kit uses. */
export interface AuthLike {
    listUsers(maxResults: number, pageToken?: string): Promise<{ users: CleanupUser[]; pageToken?: string }>;
    deleteUser(uid: string): Promise<void>;
    deleteUsers(uids: string[]): Promise<{ successCount: number; failureCount: number; errors: Array<{ index: number; error: { code?: string } }> }>;
}

export interface Deps {
    auth: AuthLike;
    queue: TaskQueueLike<PagePayload>;
    log: KitLogger;
    now(): number;
    sleep(ms: number): Promise<void>;
}

/** The run id of a scheduled start: the same schedule slot always gives the same id. */
export function runIdFor(scheduleTime: string): string {
    return `run-${scheduleTime.replace(/[^A-Za-z0-9]/g, "")}`;
}

export function firstPayload(runId: string, startedAt: string): PagePayload {
    return { runId, page: 0, pageToken: null, matched: 0, deleted: 0, failed: 0, startedAt };
}

/** Why the config cannot run, or null. */
function configProblem(config: CleanupConfig): string | null {
    try {
        validateRules(config.rules);
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
    if (!Number.isInteger(config.maxDeletionsPerRun) || config.maxDeletionsPerRun < 1) {
        return `MAX_DELETIONS_PER_RUN must be a whole number, 1 or more (it is ${config.maxDeletionsPerRun}).`;
    }
    return null;
}

/** Checks the settings; logs and returns false when the run must not go on. */
function readyToRun(config: CleanupConfig, log: KitLogger): boolean {
    const problem = configProblem(config);
    if (problem) {
        log.error(`${problem} No account was listed or deleted.`);
        return false;
    }
    if (!rulesEnabled(config.rules)) {
        log.info("Every rule is off (0 days): nothing to do. No account was listed.");
        return false;
    }
    return true;
}

/** The task id of a page (`<runId>-p<page>`): a page enqueued twice is refused. */
export function taskId(payload: PagePayload): string {
    return pageTaskId({ runId: payload.runId, page: payload.page, cursor: payload.pageToken });
}

function isAlreadyQueued(error: unknown): boolean {
    return (error as { code?: string } | null)?.code === "functions/task-already-exists";
}

function errorCode(error: unknown): string {
    const code = (error as { code?: unknown } | null)?.code;
    return typeof code === "string" ? code : "unknown";
}

/**
 * The scheduled start: enqueues page 0 of a new run. The task id comes from the
 * schedule time, so a schedule delivered twice is refused by Cloud Tasks and
 * starts no second run.
 */
export async function startRun(scheduleTime: string, config: CleanupConfig, deps: Deps): Promise<void> {
    const runId = runIdFor(scheduleTime);
    const log = deps.log.with({ runId });
    if (!readyToRun(config, log)) return;
    const payload = firstPayload(runId, scheduleTime);
    try {
        await deps.queue.enqueue(payload, { id: taskId(payload) });
    } catch (error) {
        if (isAlreadyQueued(error)) {
            log.info("This run already started: the schedule was delivered twice. Nothing more to do.");
            return;
        }
        throw error;
    }
    log.info("Run started: listing every account, one page at a time.", {
        rules: config.rules,
        maxDeletionsPerRun: config.maxDeletionsPerRun,
        deleteOneByOne: config.deleteOneByOne,
    });
}

/** Deletes `uids`; returns how many were deleted and how many failed. Never throws. */
async function deleteAll(uids: string[], config: CleanupConfig, deps: Deps, log: KitLogger): Promise<{ deleted: number; failed: number }> {
    if (uids.length === 0) return { deleted: 0, failed: 0 };
    if (!config.deleteOneByOne) {
        try {
            const result = await deps.auth.deleteUsers(uids);
            for (const { index, error } of result.errors) {
                log.warn("Could not delete an account.", { uid: uids[index], code: error.code ?? "unknown" });
            }
            return { deleted: result.successCount, failed: result.failureCount };
        } catch (error) {
            log.warn("The bulk deletion failed: no account of this page was deleted.", { count: uids.length, code: errorCode(error) });
            return { deleted: 0, failed: uids.length };
        }
    }
    let deleted = 0;
    let failed = 0;
    let lastStart: number | null = null;
    for (const uid of uids) {
        if (lastStart !== null) {
            const wait = lastStart + DELETE_SPACING_MS - deps.now();
            if (wait > 0) await deps.sleep(wait);
        }
        lastStart = deps.now();
        try {
            await deps.auth.deleteUser(uid);
            deleted++;
        } catch (error) {
            // Already gone (deleted by someone else, or by this same task delivered twice): done.
            if (errorCode(error) === "auth/user-not-found") {
                deleted++;
            } else {
                failed++;
                log.warn("Could not delete an account.", { uid, code: errorCode(error) });
            }
        }
    }
    return { deleted, failed };
}

/** One page of a run. Safe to run twice for the same payload. */
export async function cleanupPage(payload: PagePayload, config: CleanupConfig, deps: Deps): Promise<void> {
    const log = deps.log.with({ runId: payload.runId, page: payload.page });
    if (!readyToRun(config, log)) return;

    const listed = await deps.auth.listUsers(PAGE_SIZE, payload.pageToken ?? undefined);
    const now = deps.now();
    const matches: Array<{ uid: string; reason: Reason }> = [];
    for (const user of listed.users) {
        const reason = classify(user, config.rules, now);
        if (reason) matches.push({ uid: user.uid, reason });
    }
    const byReason = Object.fromEntries(REASONS.map((r) => [r, matches.filter((m) => m.reason === r).length])) as Record<Reason, number>;
    const matched = payload.matched + matches.length;
    const cap = config.maxDeletionsPerRun;
    const pageFields = {
        listed: listed.users.length,
        matched: matches.length,
        byReason,
        sampleUids: matches.slice(0, SAMPLE_UIDS).map((m) => m.uid),
    };

    let deleted = payload.deleted;
    let failed = payload.failed;
    let capReached = false;
    if (enforces(config.mode)) {
        const room = Math.max(0, cap - deleted);
        const batch = matches.slice(0, room).map((m) => m.uid);
        const result = await deleteAll(batch, config, deps, log);
        deleted += result.deleted;
        failed += result.failed;
        log.info(`Page ${payload.page}: deleted ${result.deleted} of ${matches.length} matching accounts.`, {
            ...pageFields,
            deleted: result.deleted,
            failed: result.failed,
        });
        // The cap: more matched than it allowed, or it is full and more pages are left.
        capReached = matches.length > room || (deleted >= cap && Boolean(listed.pageToken));
    } else {
        log.info(`Page ${payload.page}: would delete ${matches.length} accounts.`, pageFields);
        if (payload.matched <= cap && matched > cap) {
            log.warn(
                `This run matched more than MAX_DELETIONS_PER_RUN (${cap}) accounts: in enforce it would stop after deleting ${cap}. ` +
                    "Counting goes on.",
                { matched, maxDeletionsPerRun: cap },
            );
        }
    }

    const totals = { matched, deleted, failed };
    if (capReached) {
        log.error(
            `Stopped: the run reached MAX_DELETIONS_PER_RUN (${cap}). ${deleted} accounts were deleted and ${matched} matched so far; ` +
                "the pages after this one were not read. Raise the setting, or let the next run go on.",
            { ...totals, maxDeletionsPerRun: cap, pages: payload.page + 1 },
        );
        return;
    }

    if (listed.pageToken) {
        const next: PagePayload = { ...payload, page: payload.page + 1, pageToken: listed.pageToken, ...totals };
        const bulk = enforces(config.mode) && !config.deleteOneByOne;
        try {
            await deps.queue.enqueue(next, {
                id: taskId(next),
                ...(bulk ? { scheduleDelaySeconds: BULK_PAGE_DELAY_SECONDS } : {}),
            });
        } catch (error) {
            // A retried page whose next page is already queued.
            if (!isAlreadyQueued(error)) throw error;
        }
        return;
    }

    const verb = enforces(config.mode) ? "deleted" : "would have deleted";
    log.info(`Run finished: ${verb} ${enforces(config.mode) ? deleted : matched} accounts.`, {
        ...totals,
        pages: payload.page + 1,
        seconds: Math.round((now - Date.parse(payload.startedAt)) / 1000) || 0,
    });
}
