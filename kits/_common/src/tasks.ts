import { firestoreLocationToFunctionRegion } from "./region.js";

/** The part of firebase-admin's TaskQueue a kit uses (injected, so tests need no SDK). */
export interface TaskQueueLike<T> {
    enqueue(data: T, options?: { id?: string; scheduleDelaySeconds?: number }): Promise<void>;
}

/**
 * The queue path of a task function of this kit instance.
 *
 * The name is the function's export name, unprefixed: firebase-admin (14.2+)
 * adds the deployed `kit-<instance>-` prefix itself from
 * `FIREBASE_KIT_INSTANCE_ID`. Every function of an instance deploys to one
 * region, so the caller's own `FUNCTION_REGION` (set by the CLI) is the
 * queue's; `DATABASE_REGION` is the fallback for local runs; with neither, the
 * bare name (firebase-admin then uses us-central1, the CLI's default too).
 */
export function queuePath(functionName: string, env: NodeJS.ProcessEnv = process.env): string {
    if (!/^[A-Za-z][A-Za-z0-9]*$/.test(functionName)) {
        throw new Error(`not a function export name: ${JSON.stringify(functionName)}`);
    }
    const region = env.FUNCTION_REGION?.trim() || firestoreLocationToFunctionRegion(env.DATABASE_REGION);
    return region ? `locations/${region}/functions/${functionName}` : functionName;
}

/** One page of a long run: where to start, and the run it belongs to. */
export interface PagePayload<C> {
    /** Identifies the run in the logs and in task ids. */
    runId: string;
    /** The page number, from 0. */
    page: number;
    /** Where the page starts (a document path, a page token…); null on the first page. */
    cursor: C | null;
}

/** The task id of a page: a retried enqueue of the same page is refused, never run twice. */
export function pageTaskId(payload: PagePayload<unknown>): string {
    const safe = payload.runId.replace(/[^A-Za-z0-9_-]/g, "_");
    return `${safe}-p${payload.page}`;
}

/**
 * Enqueues the page after `current`, starting at `nextCursor`. Returns the
 * payload enqueued, or null when there is no next page (`nextCursor` null) or
 * the run reached `maxPages`.
 */
export async function enqueueNextPage<C>(
    queue: TaskQueueLike<PagePayload<C>>,
    current: PagePayload<C>,
    nextCursor: C | null,
    options: { maxPages?: number; delaySeconds?: number } = {},
): Promise<PagePayload<C> | null> {
    if (nextCursor === null) {
        return null;
    }
    const next: PagePayload<C> = { runId: current.runId, page: current.page + 1, cursor: nextCursor };
    if (options.maxPages !== undefined && next.page >= options.maxPages) {
        return null;
    }
    try {
        await queue.enqueue(next, {
            id: pageTaskId(next),
            ...(options.delaySeconds ? { scheduleDelaySeconds: options.delaySeconds } : {}),
        });
    } catch (err) {
        // The page is already queued (a retried task): nothing to do.
        if ((err as { code?: string } | null)?.code !== "functions/task-already-exists") {
            throw err;
        }
    }
    return next;
}

/** The first page of a new run. */
export function firstPage<C>(runId: string): PagePayload<C> {
    return { runId, page: 0, cursor: null };
}
