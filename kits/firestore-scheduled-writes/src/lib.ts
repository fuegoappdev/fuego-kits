// The delivery run as a plain function over an injected Firestore: what the
// unit tests call. Importing this file has no side effect (it is the
// package's "./lib" export).
import type { KitLogger } from "../../_common/src/log.js";
import type { Config } from "./config.js";
import { parseQueueDoc, type ProblemCode, type QueuedWrite, targetAllowed } from "./queue.js";

/** The parts of firebase-admin's Firestore the run uses. */
export interface DocRef {
    readonly id: string;
    readonly path: string;
}
export interface DocSnap {
    readonly id: string;
    readonly ref: DocRef;
    readonly exists: boolean;
    data(): Record<string, unknown> | undefined;
}
export interface Query {
    where(field: string, op: "<=", value: unknown): Query;
    orderBy(field: string): Query;
    startAfter(snap: DocSnap): Query;
    limit(n: number): Query;
    get(): Promise<{ docs: DocSnap[] }>;
}
export interface Tx {
    get(ref: DocRef): Promise<DocSnap>;
    set(ref: DocRef, data: Record<string, unknown>, options?: { merge: boolean }): unknown;
    update(ref: DocRef, data: Record<string, unknown>): unknown;
    create(ref: DocRef, data: Record<string, unknown>): unknown;
    delete(ref: DocRef): unknown;
}
export interface Db {
    collection(path: string): Query;
    doc(path: string): DocRef;
    runTransaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
}
/** FieldValue.delete(), FieldValue.serverTimestamp() and Timestamp.fromMillis(). */
export interface Fields {
    delete(): unknown;
    serverTimestamp(): unknown;
    timestamp(ms: number): unknown;
}

export interface Deps {
    db: Db;
    fields: Fields;
    /** Wall clock in milliseconds: the run's "now" and its time budget. */
    now(): number;
    log: KitLogger;
    /** Written to `leaseOwner`; unique per run. */
    runId: string;
}

export interface RunResult {
    delivered: number;
    expired: number;
    errors: number;
    /** Claimed but not delivered (a transient failure): due again once the lease is over. */
    retried: number;
    /** Held by another run. */
    skipped: number;
}

/** A run stops starting new pages after this long (the function times out at 60 s). */
export const RUN_BUDGET_MS = 45_000;
/** Queue documents of a page handled at the same time. */
const CONCURRENCY = 10;

type Outcome = "delivered" | "expired" | "error" | "retried" | "skipped";

function millisOf(v: unknown): number | undefined {
    return v && typeof (v as { toMillis?: unknown }).toMillis === "function" ? (v as { toMillis(): number }).toMillis() : undefined;
}

/**
 * Whether retrying cannot help: gRPC INVALID_ARGUMENT (Firestore refuses the
 * write: too large, a reserved field name), or an error with no gRPC code at
 * all, which the Admin SDK throws when it refuses the data itself before
 * sending it. Every other failure (unavailable, deadline, contention) passes.
 */
function isPermanent(e: unknown): boolean {
    const code = (e as { code?: unknown })?.code;
    if (code === undefined || code === null) return true;
    return code === 3 || code === "invalid-argument" || code === "INVALID_ARGUMENT";
}

/**
 * Delivers every queue document whose `deliverTime` has passed, oldest first,
 * page after page, until none is left or the time budget is spent.
 */
export async function deliverDue(config: Config, deps: Deps): Promise<RunResult> {
    const { db, log } = deps;
    if (config.allowedPrefixes.length === 0) {
        log.error("ALLOWED_TARGET_PREFIXES is empty: nothing is delivered until it names the paths the queue may write to");
        throw new Error("ALLOWED_TARGET_PREFIXES is empty");
    }
    const started = deps.now();
    const result: RunResult = { delivered: 0, expired: 0, errors: 0, retried: 0, skipped: 0 };
    const due = db
        .collection(config.queueCollection)
        .where("deliverTime", "<=", deps.fields.timestamp(started))
        .orderBy("deliverTime")
        .limit(config.batchSize);

    let cursor: DocSnap | undefined;
    for (;;) {
        const page = await (cursor ? due.startAfter(cursor) : due).get();
        for (let i = 0; i < page.docs.length; i += CONCURRENCY) {
            const outcomes = await Promise.all(page.docs.slice(i, i + CONCURRENCY).map((snap) => handle(snap.ref, config, deps)));
            for (const o of outcomes) {
                if (o === "delivered") result.delivered++;
                else if (o === "expired") result.expired++;
                else if (o === "error") result.errors++;
                else if (o === "retried") result.retried++;
                else result.skipped++;
            }
        }
        if (page.docs.length < config.batchSize) break;
        cursor = page.docs[page.docs.length - 1];
        if (deps.now() - started >= RUN_BUDGET_MS) {
            log.info("time budget spent, the next run goes on", { ...result });
            break;
        }
    }
    if (result.delivered + result.expired + result.errors + result.retried > 0) log.info("run done", { ...result });
    return result;
}

async function handle(ref: DocRef, config: Config, deps: Deps): Promise<Outcome> {
    const log = deps.log.with({ queueDocument: ref.id });
    // Nothing here may reject: one failing document must not end the run.
    try {
        if (!(await claim(ref, config, deps))) return "skipped";
    } catch (e) {
        log.warn("claim failed, retried by a later run", { error: errorText(e) });
        return "retried";
    }
    try {
        return await deliver(ref, config, deps, log);
    } catch (e) {
        if (!isPermanent(e)) {
            log.warn("delivery failed, retried after the lease", { error: errorText(e) });
            return "retried";
        }
        log.warn("Firestore refused the write", { error: errorText(e) });
        try {
            return (await mark(ref, deps, "invalid-write")) ? "error" : "skipped";
        } catch (e2) {
            log.warn("could not mark the write as refused, retried after the lease", { error: errorText(e2) });
            return "retried";
        }
    }
}

function errorText(e: unknown): string {
    // The message of a Firestore error names the path and the code, never the document's content.
    return e instanceof Error ? e.message.slice(0, 300) : String(e).slice(0, 300);
}

/** Sets a lease on a due document no other run holds. */
async function claim(ref: DocRef, config: Config, deps: Deps): Promise<boolean> {
    return deps.db.runTransaction(async (tx) => {
        const now = deps.now();
        const snap = await tx.get(ref);
        const data = snap.data();
        if (!snap.exists || !data) return false;
        const deliverTime = millisOf(data.deliverTime);
        if (deliverTime === undefined || deliverTime > now) return false;
        const lease = millisOf(data.leaseUntil);
        if (lease !== undefined && lease > now) return false;
        tx.update(ref, { leaseUntil: deps.fields.timestamp(now + config.leaseSeconds * 1000), leaseOwner: deps.runId });
        return true;
    });
}

/** The queue document is still ours: due, and leased by this run. */
function stillOurs(snap: DocSnap, deps: Deps): Record<string, unknown> | undefined {
    const data = snap.data();
    if (!snap.exists || !data || data.leaseOwner !== deps.runId || millisOf(data.deliverTime) === undefined) return undefined;
    return data;
}

function finished(deps: Deps, state: "delivered" | "expired" | "error", error?: ProblemCode): Record<string, unknown> {
    const f = deps.fields;
    return {
        state,
        ...(error ? { error } : {}),
        deliveredTime: f.serverTimestamp(),
        deliverTime: f.delete(),
        leaseUntil: f.delete(),
        leaseOwner: f.delete(),
    };
}

/** Marks a document we still hold as failed. */
async function mark(ref: DocRef, deps: Deps, error: ProblemCode): Promise<boolean> {
    return deps.db.runTransaction(async (tx) => {
        if (!stillOurs(await tx.get(ref), deps)) return false;
        tx.update(ref, finished(deps, "error", error));
        return true;
    });
}

/** Writes the target and marks the queue document, in one transaction. */
async function deliver(ref: DocRef, config: Config, deps: Deps, log: KitLogger): Promise<Outcome> {
    return deps.db.runTransaction(async (tx): Promise<Outcome> => {
        const data = stillOurs(await tx.get(ref), deps);
        if (!data) return "skipped";
        const parsed = parseQueueDoc(data, ref.id);
        const fail = (code: ProblemCode): Outcome => {
            log.warn("not delivered", { error: code });
            tx.update(ref, finished(deps, "error", code));
            return "error";
        };
        if (!parsed.ok) return fail(parsed.code);
        const write = parsed.write;
        if (write.invalidAfterTime !== undefined && write.invalidAfterTime <= deps.now()) {
            tx.update(ref, finished(deps, "expired"));
            log.info("expired", { target: write.path });
            return "expired";
        }
        if (!targetAllowed(write.path, config.allowedPrefixes, config.queueCollection)) return fail("target-not-allowed");

        const target = deps.db.doc(write.path);
        if (write.op === "update" || write.op === "create") {
            const exists = (await tx.get(target)).exists;
            if (write.op === "update" && !exists) return fail("not-found");
            if (write.op === "create" && exists) return fail("already-exists");
        }
        writeTarget(tx, target, write, config, deps);
        if (config.afterDelivery === "delete") tx.delete(ref);
        else tx.update(ref, finished(deps, "delivered"));
        log.info("delivered", { target: write.path, op: write.op });
        return "delivered";
    });
}

function writeTarget(tx: Tx, target: DocRef, write: QueuedWrite, config: Config, deps: Deps): void {
    if (write.op === "delete") {
        tx.delete(target);
        return;
    }
    const data = config.deliveredAtField ? { ...write.data, [config.deliveredAtField]: deps.fields.serverTimestamp() } : write.data!;
    if (write.op === "set") tx.set(target, data);
    else if (write.op === "merge") tx.set(target, data, { merge: true });
    else if (write.op === "update") tx.update(target, data);
    else tx.create(target, data);
}
