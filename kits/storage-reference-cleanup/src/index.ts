// The kit's deploy surface: params, roles, APIs and the exported functions,
// nothing else. No Admin SDK call, no param.value() and no network here: the
// Admin SDK starts on the first run.
import { onDocumentDeleted, onDocumentUpdated } from "firebase-functions/firestore";
import { expr } from "firebase-functions/params";
import { onTaskDispatched } from "firebase-functions/tasks";
import { requiresAPI, requiresRole } from "firebase-functions/v2";
import { instanceId, type KitLogger, kitLogger } from "../../_common/src/log.js";
import { regionOption } from "../../_common/src/region.js";
import { queuePath } from "../../_common/src/tasks.js";
import { COLLECTION_PATH, configFromParams, DATABASE, ON_UPDATE } from "./config.js";
import { type BucketLike, type Config, type Deps, deletePrefixPage as runPrefixPage, handleDeleted, handleUpdated, type PrefixPagePayload } from "./lib.js";

export const KIT_ID = "storage-reference-cleanup";

// bucket.getFiles and file.delete (storage.objects.list, storage.objects.delete).
// Granted on the whole project: a declared role cannot name one bucket.
requiresRole("roles/storage.objectUser");
// onDeleted enqueues the next page of a folder (getFunctions().taskQueue().enqueue).
requiresRole("roles/cloudtasks.enqueuer");
// A 2nd gen Firestore trigger is delivered by Eventarc to the function's Cloud
// Run service, and Cloud Tasks calls deletePrefixPage, as the kit's service account.
requiresRole("roles/eventarc.eventReceiver");
requiresRole("roles/run.invoker");
requiresAPI("firestore.googleapis.com", "Delivers the deleted (and updated) documents of the watched collection.");
requiresAPI("storage.googleapis.com", "Lists and deletes the files of the bucket.");

function isNotFound(error: unknown): boolean {
    return (error as { code?: unknown } | null)?.code === 404;
}

async function deps(config: Config, log: KitLogger): Promise<Deps> {
    const { getApps, initializeApp } = await import("firebase-admin/app");
    const { getStorage } = await import("firebase-admin/storage");
    const { getFunctions } = await import("firebase-admin/functions");
    // Only the default app counts: firebase-functions creates an app of its
    // own (`__FIREBASE_FUNCTIONS_SDK__`, common/app.js) when it builds a
    // Firestore event's snapshots before the handler runs, so on a
    // Firestore trigger getApps() is never empty.
    if (!getApps().some((app) => app.name === "[DEFAULT]")) initializeApp();
    const bucket = getStorage().bucket(config.bucket);
    const adapter: BucketLike = {
        async list(prefix, maxResults, pageToken) {
            const [files, next] = await bucket.getFiles({ prefix, maxResults, autoPaginate: false, ...(pageToken ? { pageToken } : {}) });
            return { names: files.map((f) => f.name), nextPageToken: (next as { pageToken?: string } | null)?.pageToken ?? null };
        },
        async delete(name) {
            try {
                await bucket.file(name).delete();
                return "deleted";
            } catch (error) {
                if (isNotFound(error)) return "missing";
                throw error;
            }
        },
    };
    return { bucket: adapter, queue: getFunctions().taskQueue<PrefixPagePayload>(queuePath("deletePrefixPage")), log };
}

function logger(config: Config): KitLogger {
    return kitLogger({ kit: KIT_ID, instance: instanceId(), mode: config.mode });
}

const triggerOptions = {
    ...regionOption(),
    document: expr`${COLLECTION_PATH}/{documentId}`,
    database: DATABASE,
    // A failed deletion throws and the event is retried; every step is safe to repeat.
    retry: true,
};

/** A document was deleted: delete the files it referenced and its folder's first page. */
export const onDeleted = onDocumentDeleted(triggerOptions, async (event) => {
    const config = configFromParams();
    const log = logger(config);
    await handleDeleted({ id: event.id, document: event.document, params: event.params }, event.data?.data(), config, await deps(config, log));
});

/**
 * A document was updated: with ON_UPDATE, delete the files whose reference the
 * update removed. A kit cannot leave a function out by a setting, so this one
 * is always deployed and returns at once when ON_UPDATE is off.
 */
export const onUpdated = onDocumentUpdated(triggerOptions, async (event) => {
    if (!ON_UPDATE.value()) return;
    const config = configFromParams();
    const log = logger(config);
    await handleUpdated(
        { id: event.id, document: event.document, params: event.params },
        event.data?.before.data(),
        event.data?.after.data(),
        config,
        await deps(config, log),
    );
});

/** One more page of a deleted document's folder. */
export const deletePrefixPage = onTaskDispatched<PrefixPagePayload>(
    {
        retryConfig: { maxAttempts: 5, minBackoffSeconds: 30 },
        rateLimits: { maxConcurrentDispatches: 6 },
        timeoutSeconds: 540,
    },
    async (request) => {
        const config = configFromParams();
        const log = logger(config);
        await runPrefixPage(request.data, config, await deps(config, log));
    },
);
