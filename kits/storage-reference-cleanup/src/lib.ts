// What the functions do, as plain functions over injected clients: what the
// unit tests call. Importing this file has no side effect (it is the package's
// "./lib" export).
//
// A deleted document's files are found two ways: the references in its
// FILE_FIELDS, and every object under its PREFIX_TEMPLATE folder. Field
// references are deleted by the event function. A folder is listed one page
// at a time: the event function does the first page, and each further page is
// a `deletePrefixPage` task whose payload carries the page token and how many
// objects the document has used of its cap. Nothing is stored anywhere else.
import type { KitLogger } from "../../_common/src/log.js";
import { enforces, type Mode } from "../../_common/src/mode.js";
import { pageTaskId, type TaskQueueLike } from "../../_common/src/tasks.js";
import { checkPrefixTemplate, DOCUMENT_ID, isAllowed, normalizeAllowedPrefix, resolvePrefix } from "./prefix.js";
import { collectReferences, isSafeObjectPath, parseReference } from "./refs.js";

/** Objects per listing page. */
export const PAGE_SIZE = 500;
/** Deletions in flight at once. */
export const DELETE_CONCURRENCY = 10;
/** At most this many object names in one log line. */
export const SAMPLE_NAMES = 20;

export interface Config {
    mode: Mode;
    /** The watched collection, wildcards allowed (`users/{uid}/posts`). */
    collectionPath: string;
    bucket: string;
    fileFields: string[];
    /** A folder template (`posts/{documentId}/`), or "" for none. */
    prefixTemplate: string;
    /** ALLOWED_PREFIX as written; "" for the whole bucket. */
    allowedPrefix: string;
    onUpdate: boolean;
    /** Most objects one document may delete, field references and folder together. */
    maxObjectsPerDocument: number;
}

/** The part of a Cloud Storage bucket the kit uses. */
export interface BucketLike {
    /** One page of the objects whose name starts with `prefix` (no delimiter: every level). */
    list(prefix: string, maxResults: number, pageToken: string | null): Promise<{ names: string[]; nextPageToken: string | null }>;
    /** Deletes an object; "missing" when it was already gone. */
    delete(name: string): Promise<"deleted" | "missing">;
}

/** The task payload of one page of a folder. */
export interface PrefixPagePayload {
    /** The id of the event that deleted the document. */
    runId: string;
    /** The page number, from 0 (page 0 runs in the event function). */
    page: number;
    /** The deleted document's path (for the logs). */
    documentPath: string;
    /** The folder, ending with `/`. */
    prefix: string;
    /** The listing's page token; null on the first page. */
    pageToken: string | null;
    /** Objects of this document counted against the cap before this page. */
    counted: number;
    /** Objects of the folder deleted (or, simulated, found) before this page. */
    deleted: number;
}

export interface Deps {
    bucket: BucketLike;
    queue: TaskQueueLike<PrefixPagePayload>;
    log: KitLogger;
}

/** A document event, as the handlers need it. */
export interface DocumentEvent {
    id: string;
    /** The document path, relative to the database (`users/u1/posts/p1`). */
    document: string;
    /** The wildcard values of the trigger path, `documentId` included. */
    params: Record<string, string>;
}

export interface Outcome {
    /** Objects deleted, or found in simulate mode. */
    deleted: number;
    /** Objects already gone (enforce only). */
    missing: number;
    failed: number;
}

/** The trigger path of the functions: `<COLLECTION_PATH>/{documentId}`. */
export function triggerPath(collectionPath: string): string {
    return `${collectionPath.trim().replace(/^\/+|\/+$/g, "")}/{${DOCUMENT_ID}}`;
}

/** Why the settings cannot run, or null. */
export function configProblem(config: Config): string | null {
    if (config.bucket.trim() === "") return "BUCKET is empty.";
    if (config.fileFields.every((f) => f.trim() === "") && config.prefixTemplate.trim() === "") {
        return "Neither FILE_FIELDS nor PREFIX_TEMPLATE is set: there is nothing to delete.";
    }
    if (config.prefixTemplate.trim() !== "") {
        const problem = checkPrefixTemplate(config.prefixTemplate.trim(), triggerPath(config.collectionPath));
        if (problem) return problem;
    }
    try {
        normalizeAllowedPrefix(config.allowedPrefix);
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
    if (!Number.isInteger(config.maxObjectsPerDocument) || config.maxObjectsPerDocument < 1) {
        return `MAX_OBJECTS_PER_DOCUMENT must be a whole number, 1 or more (it is ${config.maxObjectsPerDocument}).`;
    }
    return null;
}

function sample(names: string[]): { count: number; sample: string[] } {
    return { count: names.length, sample: names.slice(0, SAMPLE_NAMES) };
}

function errorCode(error: unknown): string {
    const code = (error as { code?: unknown } | null)?.code;
    return typeof code === "string" || typeof code === "number" ? String(code) : "unknown";
}

/** Deletes `names` (or, in simulate mode, only counts them). Never throws. */
async function deleteAll(names: string[], mode: Mode, deps: Deps, log: KitLogger): Promise<Outcome> {
    const outcome: Outcome = { deleted: 0, missing: 0, failed: 0 };
    if (!enforces(mode)) {
        outcome.deleted = names.length;
        return outcome;
    }
    let next = 0;
    const worker = async () => {
        while (next < names.length) {
            const name = names[next++] as string;
            try {
                if ((await deps.bucket.delete(name)) === "deleted") outcome.deleted++;
                else outcome.missing++;
            } catch (error) {
                outcome.failed++;
                log.warn("Could not delete a file.", { object: name, code: errorCode(error) });
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(DELETE_CONCURRENCY, names.length) }, worker));
    return outcome;
}

/** The objects `data`'s file fields point to in the bucket, inside the allowed folder. */
function referencedObjects(data: Record<string, unknown> | undefined, config: Config, allowed: string, log: KitLogger): string[] {
    let otherBucket = 0;
    const paths = new Set<string>();
    for (const value of collectReferences(data, config.fileFields)) {
        const path = parseReference(value, config.bucket, () => otherBucket++);
        if (path !== null) paths.add(path);
    }
    if (otherBucket > 0) {
        log.warn("Some references name another bucket: the kit only deletes in its own bucket, and leaves them.", { count: otherBucket, bucket: config.bucket });
    }
    const all = [...paths];
    const outside = all.filter((p) => !isAllowed(p, allowed));
    if (outside.length > 0) {
        log.warn("Some referenced files are outside ALLOWED_PREFIX and are left.", { allowedPrefix: allowed, ...sample(outside) });
    }
    return all.filter((p) => isAllowed(p, allowed));
}

/** Deletes the referenced objects; returns the outcome, or null when the cap refused them. */
async function deleteReferenced(names: string[], config: Config, deps: Deps, log: KitLogger): Promise<Outcome | null> {
    if (names.length > config.maxObjectsPerDocument) {
        log.error("The document references more files than MAX_OBJECTS_PER_DOCUMENT: none was deleted.", {
            max: config.maxObjectsPerDocument,
            ...sample(names),
        });
        return null;
    }
    if (names.length === 0) return { deleted: 0, missing: 0, failed: 0 };
    const outcome = await deleteAll(names, config.mode, deps, log);
    const verb = enforces(config.mode) ? "Deleted the referenced files." : "Would delete the referenced files.";
    log.info(verb, { ...sample(names), deleted: outcome.deleted, alreadyGone: outcome.missing, failed: outcome.failed });
    return outcome;
}

function readyToRun(config: Config, log: KitLogger): string | null {
    const problem = configProblem(config);
    if (problem) {
        log.error(`${problem} No file was deleted.`);
        return null;
    }
    return normalizeAllowedPrefix(config.allowedPrefix);
}

/**
 * A document was deleted: delete the files its fields referenced, then its
 * folder's first page. Safe to run twice for the same event: a second run
 * finds the files gone. Throws when a deletion failed, so the event is retried.
 */
export async function handleDeleted(event: DocumentEvent, data: Record<string, unknown> | undefined, config: Config, deps: Deps): Promise<void> {
    const log = deps.log.with({ eventId: event.id, document: event.document });
    const allowed = readyToRun(config, log);
    if (allowed === null) return;

    const names = referencedObjects(data, config, allowed, log);
    const referenced = await deleteReferenced(names, config, deps, log);
    if (referenced === null) return;
    let failed = referenced.failed;

    const template = config.prefixTemplate.trim();
    if (template !== "") {
        const resolved = resolvePrefix(template, event.params);
        if ("refused" in resolved) {
            log.warn("No folder for this document: the prefix template could not be filled.", { reason: resolved.refused });
        } else if (!isAllowed(resolved.prefix, allowed)) {
            log.warn("The document's folder is outside ALLOWED_PREFIX: it is left.", { prefix: resolved.prefix, allowedPrefix: allowed });
        } else {
            const first: PrefixPagePayload = {
                runId: event.id,
                page: 0,
                documentPath: event.document,
                prefix: resolved.prefix,
                pageToken: null,
                counted: names.length,
                deleted: 0,
            };
            failed += await runPrefixPage(first, config, allowed, deps);
        }
    }
    if (failed > 0) throw new Error(`${failed} file(s) could not be deleted; the event will be retried.`);
}

/**
 * A document was updated (only with ON_UPDATE): delete the objects its fields
 * referenced before and no longer reference, wherever in the file fields they
 * moved. The folder is never touched on an update.
 */
export async function handleUpdated(
    event: DocumentEvent,
    before: Record<string, unknown> | undefined,
    after: Record<string, unknown> | undefined,
    config: Config,
    deps: Deps,
): Promise<void> {
    if (!config.onUpdate) return;
    const log = deps.log.with({ eventId: event.id, document: event.document });
    const allowed = readyToRun(config, log);
    if (allowed === null) return;
    if (config.fileFields.every((f) => f.trim() === "")) return;

    const kept = new Set<string>();
    for (const value of collectReferences(after, config.fileFields)) {
        const path = parseReference(value, config.bucket);
        if (path !== null) kept.add(path);
    }
    const removed = referencedObjects(before, config, allowed, log).filter((p) => !kept.has(p));
    const outcome = await deleteReferenced(removed, config, deps, log);
    if (outcome && outcome.failed > 0) throw new Error(`${outcome.failed} file(s) could not be deleted; the event will be retried.`);
}

/** Checks a folder payload from a task: the kit never trusts it more than its settings. */
function payloadProblem(payload: PrefixPagePayload, allowed: string): string | null {
    const { prefix } = payload;
    if (typeof prefix !== "string" || !prefix.endsWith("/") || !isSafeObjectPath(prefix.slice(0, -1))) return "the folder is not a safe path";
    if (!isAllowed(prefix, allowed)) return "the folder is outside ALLOWED_PREFIX";
    if (!Number.isInteger(payload.counted) || payload.counted < 0 || !Number.isInteger(payload.page) || payload.page < 0) return "the counters are not valid";
    return null;
}

/** One page of a folder; returns how many deletions failed. Enqueues the next page. */
async function runPrefixPage(payload: PrefixPagePayload, config: Config, allowed: string, deps: Deps): Promise<number> {
    const log = deps.log.with({ eventId: payload.runId, document: payload.documentPath, prefix: payload.prefix, page: payload.page });
    const problem = payloadProblem(payload, allowed);
    if (problem) {
        log.error(`Refused a folder page: ${problem}. No file was deleted.`);
        return 0;
    }
    const listed = await deps.bucket.list(payload.prefix, PAGE_SIZE, payload.pageToken);
    const names = listed.names.filter((n) => isSafeObjectPath(n) && isAllowed(n, allowed));
    const counted = payload.counted + names.length;
    if (counted > config.maxObjectsPerDocument) {
        log.error("The document's folder holds more files than MAX_OBJECTS_PER_DOCUMENT allows: this page and the rest were not deleted.", {
            max: config.maxObjectsPerDocument,
            countedBefore: payload.counted,
            onThisPage: names.length,
            deletedFromFolder: payload.deleted,
        });
        return 0;
    }
    const outcome = await deleteAll(names, config.mode, deps, log);
    const deleted = payload.deleted + outcome.deleted;
    const verb = enforces(config.mode) ? "Deleted a page of the document's folder." : "Would delete a page of the document's folder.";
    log.info(verb, { ...sample(names), deleted: outcome.deleted, alreadyGone: outcome.missing, failed: outcome.failed, folderTotal: deleted });

    if (listed.nextPageToken) {
        const next: PrefixPagePayload = { ...payload, page: payload.page + 1, pageToken: listed.nextPageToken, counted, deleted };
        try {
            await deps.queue.enqueue(next, { id: pageTaskId({ runId: next.runId, page: next.page, cursor: next.pageToken }) });
        } catch (error) {
            if ((error as { code?: string } | null)?.code !== "functions/task-already-exists") throw error;
        }
    } else {
        log.info(enforces(config.mode) ? "The document's folder is done." : "The document's folder is done (simulated).", { folderTotal: deleted });
    }
    return outcome.failed;
}

/** A `deletePrefixPage` task. Throws when a deletion failed, so the task is retried. */
export async function deletePrefixPage(payload: PrefixPagePayload, config: Config, deps: Deps): Promise<void> {
    const log = deps.log.with({ eventId: payload?.runId });
    const allowed = readyToRun(config, log);
    if (allowed === null) return;
    if (config.prefixTemplate.trim() === "") {
        log.error("PREFIX_TEMPLATE is empty now: the folder task stops. No file was deleted.");
        return;
    }
    const failed = await runPrefixPage(payload, config, allowed, deps);
    if (failed > 0) throw new Error(`${failed} file(s) could not be deleted; the task will be retried.`);
}
