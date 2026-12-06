// The kit's deploy surface: params, roles, APIs and the exported functions,
// nothing else. No Admin SDK call, no param.value() and no network here: the
// Admin SDK starts on the first run.
import { onDocumentCreated } from "firebase-functions/firestore";
import { onCall } from "firebase-functions/https";
import { expr } from "firebase-functions/params";
import { onSchedule } from "firebase-functions/scheduler";
import { onTaskDispatched } from "firebase-functions/tasks";
import { requiresAPI, requiresRole } from "firebase-functions/v2";
import { instanceId, kitLogger } from "../../_common/src/log.js";
import { regionOption } from "../../_common/src/region.js";
import { queuePath } from "../../_common/src/tasks.js";
import { type Config, configFromParams, DATABASE, databaseURL, ENFORCE_APP_CHECK, EXPORTS_COLLECTION } from "./config.js";
import * as lib from "./lib.js";
import type { ArchiveLike } from "./sink.js";

export const KIT_ID = "export-user-data";

// Reads the user's documents, and reads and writes the status documents (transactions).
requiresRole("roles/datastore.user");
// Reads the user's Realtime Database paths.
requiresRole("roles/firebasedatabase.viewer");
// Reads the user's files, writes the export, deletes expired exports.
requiresRole("roles/storage.objectAdmin");
// auth.getUser for auth.json.
requiresRole("roles/firebaseauth.viewer");
// requestExport and onExportRequested enqueue runExport.
requiresRole("roles/cloudtasks.enqueuer");
// onExportRequested is a Firestore trigger delivered by Eventarc.
requiresRole("roles/eventarc.eventReceiver");
// Cloud Tasks, Cloud Scheduler and Eventarc invoke the functions as the kit's service account.
requiresRole("roles/run.invoker");
requiresAPI("firestore.googleapis.com", "Reads the user's documents and keeps the export status documents.");
requiresAPI("storage.googleapis.com", "Reads the user's files and writes the exports.");
requiresAPI("identitytoolkit.googleapis.com", "Reads the user's Authentication record.");
requiresAPI("cloudtasks.googleapis.com", "Runs each export as a task.");

async function admin() {
    const { getApps, initializeApp } = await import("firebase-admin/app");
    // Only the default app counts: firebase-functions creates an app of its own
    // (`__FIREBASE_FUNCTIONS_SDK__`) to build a Firestore event's snapshots, so
    // on onExportRequested getApps() is never empty.
    if (!getApps().some((app) => app.name === "[DEFAULT]")) initializeApp();
    const firestore = await import("firebase-admin/firestore");
    const { getFunctions } = await import("firebase-admin/functions");
    return { firestore, getFunctions };
}

async function baseDeps(config: Config) {
    const { firestore, getFunctions } = await admin();
    const db = firestore.getFirestore(DATABASE.value());
    const { firestoreStatusStore } = await import("./store.js");
    return {
        db,
        firestore,
        store: firestoreStatusStore(db, config.exportsCollection, firestore),
        queue: getFunctions().taskQueue<lib.TaskPayload>(queuePath("runExport")),
        log: kitLogger({ kit: KIT_ID, instance: instanceId() }),
        now: () => Date.now(),
    };
}

/** A signed-in user asks for a copy of their own data. */
export const requestExport = onCall({ ...regionOption(), enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
    const config = configFromParams();
    return lib.requestExport(request.auth, config, await baseDeps(config));
});

/** An admin (or Fuego) creates `{uid}` in EXPORTS_COLLECTION to export that user's data. */
export const onExportRequested = onDocumentCreated(
    { ...regionOption(), document: expr`${EXPORTS_COLLECTION}/{exportId}`, database: DATABASE },
    async (event) => {
        const config = configFromParams();
        await lib.acceptAdminRequest(String(event.params.exportId), event.data?.data(), await baseDeps(config));
    },
);

/** Writes one export. 30 minutes is the most a task queue function may run. */
export const runExport = onTaskDispatched<lib.TaskPayload>(
    {
        ...regionOption(),
        timeoutSeconds: 1800,
        memory: "1GiB",
        // A delivery that finds the export still running throws. A retry
        // waits at least 15 minutes: with the 30-minute timeout, it comes
        // after the 40 minutes past startedAt that let it take a dead run over.
        retryConfig: { maxAttempts: 5, minBackoffSeconds: 900 },
        rateLimits: { maxConcurrentDispatches: 2 },
    },
    async (request) => {
        const config = configFromParams();
        const base = await baseDeps(config);
        const { getStorage } = await import("firebase-admin/storage");
        const { getDatabase, getDatabaseWithUrl } = await import("firebase-admin/database");
        const { getAuth } = await import("firebase-admin/auth");
        const { default: archiver } = await import("archiver");
        const storage = getStorage();
        const bucket = (name: string | null) => (name ? storage.bucket(name) : storage.bucket());
        await lib.runExport(request.data, config, {
            store: base.store,
            log: base.log,
            now: base.now,
            output: bucket(config.outputBucket || null) as never,
            newArchive: () => archiver("zip", { zlib: { level: 6 } }) as unknown as ArchiveLike,
            firestore: () => base.db as never,
            documentId: base.firestore.FieldPath.documentId(),
            database: () => {
                const url = databaseURL(config.databaseInstance, config.databaseLocation);
                return url ? getDatabaseWithUrl(url) : getDatabase();
            },
            storage: () => ({ bucket: bucket as never }),
            auth: () => getAuth(),
        });
    },
);

/** Deletes the exports past their retention. */
export const deleteExpiredExports = onSchedule({ ...regionOption(), schedule: "every 6 hours" }, async () => {
    const config = configFromParams();
    const base = await baseDeps(config);
    const { getStorage } = await import("firebase-admin/storage");
    const storage = getStorage();
    await lib.deleteExpired(base.now(), config, { store: base.store, bucket: (name) => storage.bucket(name) as never, log: base.log });
});
