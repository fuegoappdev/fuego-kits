// Handlers as plain functions over injected clients: what the unit tests call.
// Importing this file has no side effect (it is the package's "./lib" export).
import { HttpsError } from "firebase-functions/https";
import type { KitLogger } from "../../_common/src/log.js";
import type { TaskQueueLike } from "../../_common/src/tasks.js";
import type { Config } from "./config.js";
import { checkUid } from "./paths.js";
import { canRequest, type ExportDoc, newExportDoc, STALE_MS, taskId } from "./requests.js";
import { type ArchiveLike, type BucketLike, type ExportSink, FolderSink, ZipSink } from "./sink.js";
import { type AuthLike, exportAuth } from "./sources/auth.js";
import { type DatabaseLike, exportDatabase } from "./sources/database.js";
import { exportFirestore, type FirestoreLike } from "./sources/firestore.js";
import { exportStorage, type StorageLike } from "./sources/storage.js";
import { ExportError, type Note, type SourceContext, type SourceName } from "./sources/types.js";

export { ExportError } from "./sources/types.js";
export type { ExportDoc } from "./requests.js";

/** The status documents (the Firestore collection EXPORTS_COLLECTION). */
export interface StatusStore {
    /** Atomically: reads the user's exports, lets `decide` refuse (throw) or accept, and creates the new one. Returns its id. */
    createForUser(uid: string, decide: (existing: Array<ExportDoc & { id: string }>) => ExportDoc): Promise<string>;
    /** Atomically: reads one document (null when missing) and applies the change `decide` returns (null = no change). True when changed. */
    update(id: string, decide: (current: Record<string, unknown> | null) => Partial<ExportDoc> | null): Promise<boolean>;
    /** Merges fields into a document; a field set to `undefined` is removed. */
    set(id: string, fields: { [K in keyof ExportDoc]?: ExportDoc[K] | undefined }): Promise<void>;
    /** Documents whose expiresAt is at or before `now`, at most `limit`. */
    expired(now: number, limit: number): Promise<Array<ExportDoc & { id: string }>>;
}

export interface TaskPayload {
    exportId: string;
}

export interface Deps {
    store: StatusStore;
    queue: TaskQueueLike<TaskPayload>;
    log: KitLogger;
    now: () => number;
}

export interface RunDeps {
    store: StatusStore;
    log: KitLogger;
    now: () => number;
    /** The output bucket. */
    output: BucketLike;
    newArchive: () => ArchiveLike;
    firestore: () => FirestoreLike;
    /** `FieldPath.documentId()`: the order of a paged collection. */
    documentId: unknown;
    database: () => DatabaseLike;
    storage: () => StorageLike;
    auth: () => AuthLike;
}

const DAY = 86_400_000;

async function enqueue(deps: Deps, exportId: string): Promise<void> {
    try {
        await deps.queue.enqueue({ exportId }, { id: taskId(exportId) });
    } catch (err) {
        if ((err as { code?: string } | null)?.code !== "functions/task-already-exists") throw err;
    }
}

/**
 * The callable: a signed-in user asks for their own data. Only ever exports
 * `auth.uid`; nothing in the request names another user.
 */
export async function requestExport(auth: { uid: string } | undefined, config: Config, deps: Deps): Promise<{ exportId: string; statusPath: string }> {
    if (!auth?.uid) {
        throw new HttpsError("unauthenticated", "Sign in to ask for a copy of your data.");
    }
    const uid = checkUid(auth.uid);
    const now = deps.now();
    const exportId = await deps.store.createForUser(uid, (existing) => {
        const decision = canRequest(existing, now, config.minIntervalHours);
        if (decision.ok) return newExportDoc(uid, "user", now);
        if (decision.code === "already-exists") {
            throw new HttpsError("already-exists", "An export of your data is already being prepared.", { exportId: decision.exportId });
        }
        throw new HttpsError("resource-exhausted", "You asked for an export recently. Try again later.", { retryAfterSeconds: decision.retryAfterSeconds });
    });
    const log = deps.log.with({ exportId });
    try {
        await enqueue(deps, exportId);
    } catch (err) {
        log.error("could not enqueue the export", { error: (err as Error).message });
        await deps.store.set(exportId, { status: "error", error: "enqueue-failed", finishedAt: now });
        throw new HttpsError("internal", "The export could not be started.");
    }
    log.info("export requested", { requestedBy: "user" });
    return { exportId, statusPath: `${config.exportsCollection}/${exportId}` };
}

/**
 * A document created in EXPORTS_COLLECTION: with a `uid` and no `status` it is
 * an admin's request (no interval limit). The kit's own documents carry a
 * `status` and are ignored.
 */
export async function acceptAdminRequest(exportId: string, data: Record<string, unknown> | undefined, deps: Deps): Promise<"started" | "ignored" | "refused"> {
    if (!data || data.status !== undefined) return "ignored";
    const log = deps.log.with({ exportId });
    const now = deps.now();
    let valid = true;
    try {
        checkUid(data.uid);
    } catch {
        valid = false;
    }
    const changed = await deps.store.update(exportId, (cur) => {
        if (!cur || cur.status !== undefined) return null;
        return valid ? { status: "pending", requestedBy: "admin", createdAt: now } : { status: "error", error: "invalid-uid", requestedBy: "admin", createdAt: now, finishedAt: now };
    });
    if (!changed) return "ignored";
    if (!valid) {
        log.warn("admin request refused: no valid uid");
        return "refused";
    }
    await enqueue(deps, exportId);
    log.info("export requested", { requestedBy: "admin" });
    return "started";
}

/** Thrown when another delivery of the task is still running the export: Cloud Tasks retries later. */
export class ExportBusyError extends Error {}

function errorCode(err: unknown): string {
    if (err instanceof ExportError) return err.code;
    const code = (err as { code?: unknown } | null)?.code;
    if (typeof code === "string" && /^[a-z0-9/_-]{1,60}$/i.test(code)) return code;
    if (typeof code === "number") return `status-${code}`;
    return "internal";
}

/**
 * The task: claims the export, writes the user's data, then the manifest, and
 * marks it done. Safe to deliver twice: a finished export is left alone, and a
 * fresh `running` one makes this delivery throw so Cloud Tasks retries it
 * later; a `running` export older than 40 minutes is taken over.
 */
export async function runExport(payload: TaskPayload, config: Config, deps: RunDeps): Promise<"done" | "error" | "skipped"> {
    const exportId = payload.exportId;
    const log = deps.log.with({ exportId });
    const startedAt = deps.now();
    let uid = "";
    let busy = false;
    let base = "";
    const claimed = await deps.store.update(exportId, (cur) => {
        busy = false;
        if (!cur) return null;
        if (cur.status === "running") {
            if (startedAt - Number(cur.startedAt ?? 0) < STALE_MS) {
                busy = true;
                return null;
            }
        } else if (cur.status !== "pending") {
            return null;
        }
        try {
            uid = checkUid(cur.uid);
        } catch {
            return { status: "error", error: "invalid-uid", finishedAt: startedAt };
        }
        base = `${config.outputPrefix}/${uid}/${exportId}`;
        return {
            status: "running",
            startedAt,
            bucket: deps.output.name,
            storagePath: config.zip ? `${base}.zip` : `${base}/`,
            // A run that dies is still cleaned up.
            expiresAt: startedAt + config.retentionDays * DAY,
            attempt: Number(cur.attempt ?? 0) + 1,
        };
    });
    if (busy) {
        log.warn("the export is running in another delivery; retrying later");
        throw new ExportBusyError(`export ${exportId} is running`);
    }
    if (!claimed || uid === "") {
        log.info("nothing to do: the export is finished, gone or not valid");
        return "skipped";
    }
    const sink: ExportSink = config.zip ? new ZipSink(deps.output, `${base}.zip`, deps.newArchive) : new FolderSink(deps.output, base);
    const ctx: SourceContext = { uid, sink, notes: [] };
    const sources: SourceName[] = [];
    try {
        if (config.includeAuth) {
            sources.push("auth");
            await exportAuth(ctx, deps.auth());
        }
        if (config.firestorePaths.length > 0 || config.firestoreQueries.length > 0) {
            sources.push("firestore");
            await exportFirestore(ctx, { paths: config.firestorePaths, queries: config.firestoreQueries }, deps.firestore(), deps.documentId);
        }
        if (config.rtdbPaths.length > 0) {
            sources.push("database");
            await exportDatabase(ctx, config.rtdbPaths, deps.database());
        }
        if (config.storagePaths.length > 0) {
            sources.push("storage");
            await exportStorage(ctx, { paths: config.storagePaths, outputBucket: deps.output.name, outputPrefix: config.outputPrefix }, deps.storage());
        }
        const files = [...sink.files];
        await sink.put("manifest.json", `${JSON.stringify(manifest(uid, exportId, startedAt, sources, files, ctx.notes), null, 2)}\n`);
        await sink.close();
        const finishedAt = deps.now();
        const bytes = sink.files.reduce((n, f) => n + f.bytes, 0);
        await deps.store.set(exportId, {
            status: "done",
            finishedAt,
            storagePath: sink.storagePath,
            files: sink.files.length,
            bytes,
            expiresAt: finishedAt + config.retentionDays * DAY,
            error: undefined,
        });
        log.info("export done", { files: sink.files.length, bytes, notes: ctx.notes.length });
        return "done";
    } catch (err) {
        const code = errorCode(err);
        const finishedAt = deps.now();
        // The partial output stays where storagePath says, for the cleaner.
        await deps.store.set(exportId, { status: "error", error: code, finishedAt, expiresAt: finishedAt + config.retentionDays * DAY });
        log.error("export failed", { error: code, message: (err as Error).message });
        return "error";
    }
}

export interface Manifest {
    uid: string;
    exportId: string;
    createdAt: string;
    sources: SourceName[];
    /** Every file of the export but the manifest itself. */
    files: Array<{ path: string; bytes: number }>;
    /** What was configured but held nothing for this user. */
    notes: Note[];
}

export function manifest(uid: string, exportId: string, createdAt: number, sources: SourceName[], files: Array<{ path: string; bytes: number }>, notes: Note[]): Manifest {
    return { uid, exportId, createdAt: new Date(createdAt).toISOString(), sources, files, notes };
}

export interface CleanDeps {
    store: StatusStore;
    /** The bucket a status document names. */
    bucket: (name: string) => BucketLike;
    log: KitLogger;
}

/** Status documents read at a time, and the most batches one run of the cleaner handles. */
export const CLEAN_BATCH = 100;
export const CLEAN_MAX_BATCHES = 20;

/** True when `path` lies in the output folder and cannot climb out of it. */
export function underPrefix(path: string, outputPrefix: string): boolean {
    return path.startsWith(`${outputPrefix}/`) && !path.split("/").some((s) => s === ".." || s === ".");
}

/**
 * Deletes the exports past their expiresAt and marks their documents
 * `expired` (and drops their expiresAt, so the query never returns them
 * again). Only objects under OUTPUT_PREFIX are ever deleted. An export that
 * cannot be deleted (its bucket gone, an object under a hold) is logged and
 * left for the next run; the others go on.
 */
export async function deleteExpired(now: number, config: Config, deps: CleanDeps): Promise<{ expired: number; objects: number; failed: number }> {
    let expired = 0;
    let objects = 0;
    const failed = new Set<string>();
    for (let batch = 0; batch < CLEAN_MAX_BATCHES; batch++) {
        const docs = (await deps.store.expired(now, CLEAN_BATCH + failed.size)).filter((d) => !failed.has(d.id));
        if (docs.length === 0) break;
        for (const doc of docs) {
            const log = deps.log.with({ exportId: doc.id });
            try {
                objects += await deleteOutput(doc, config, deps, log);
                await deps.store.set(doc.id, { status: "expired", expiresAt: undefined });
                expired++;
                log.info("export expired");
            } catch (err) {
                failed.add(doc.id);
                const code = (err as { code?: unknown } | null)?.code;
                log.warn("could not delete an expired export; next run tries again", { error: typeof code === "string" || typeof code === "number" ? code : "internal" });
            }
        }
    }
    return { expired, objects, failed: failed.size };
}

async function deleteOutput(doc: ExportDoc, config: Config, deps: CleanDeps, log: KitLogger): Promise<number> {
    const path = doc.storagePath;
    if (!path || !doc.bucket) return 0;
    if (!underPrefix(path, config.outputPrefix)) {
        log.warn("not deleting an export outside the output folder", { outputPrefix: config.outputPrefix });
        return 0;
    }
    const bucket = deps.bucket(doc.bucket);
    if (!path.endsWith("/")) {
        await bucket.file(path).delete({ ignoreNotFound: true });
        return 1;
    }
    let objects = 0;
    // Each pass lists from the top: what it deletes leaves the listing.
    for (;;) {
        const [files] = await bucket.getFiles({ prefix: path, autoPaginate: false, maxResults: 1000 });
        if (files.length === 0) return objects;
        for (const file of files) {
            await file.delete({ ignoreNotFound: true });
            objects++;
        }
    }
}
