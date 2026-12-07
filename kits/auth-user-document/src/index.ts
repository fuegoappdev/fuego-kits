// The kit's deploy surface: params, roles, APIs and the exported functions,
// nothing else. No Admin SDK call, no param.value() and no network here.
import { randomUUID } from "node:crypto";
import { getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { FieldValue, getFirestore, Timestamp } from "firebase-admin/firestore";
import { getFunctions } from "firebase-admin/functions";
import { onUserCreated, onUserDeleted } from "firebase-functions/identity";
import { afterFirstDeploy } from "firebase-functions/lifecycle";
import { onTaskDispatched } from "firebase-functions/tasks";
import { requiresAPI, requiresRole } from "firebase-functions/v2";
import { instanceId, kitLogger } from "../../_common/src/log.js";
import { regionOption } from "../../_common/src/region.js";
import { firstPage, type PagePayload, queuePath } from "../../_common/src/tasks.js";
import { type Config, configFromParams, DATABASE } from "./config.js";
import { backfillPage, type BackfillCursor, type DbLike, handleDeleted, userToDocument, writeUserDocument } from "./lib.js";

export const KIT_ID = "auth-user-document";

// writeUserDocument, handleDeleted, backfillPage: create, transactions, getAll, batches.
requiresRole("roles/datastore.user");
// backfillPage: auth.listUsers.
requiresRole("roles/firebaseauth.viewer");
// backfillPage: enqueues the next page of backfillUsers.
requiresRole("roles/cloudtasks.enqueuer");
// The two Auth events are delivered by Eventarc to the functions' Cloud Run services.
requiresRole("roles/eventarc.eventReceiver");
requiresRole("roles/run.invoker");
requiresAPI("firestore.googleapis.com", "Holds the user documents.");
requiresAPI("identitytoolkit.googleapis.com", "Firebase Authentication: the user events and the account list of the backfill.");

function log() {
    return kitLogger({ kit: KIT_ID, instance: instanceId() });
}

// The default app by name: another function of the same codebase may have
// started a named app in this process, and getApps()[0] would be that one.
function adminApp() {
    return getApps().find((app) => app.name === "[DEFAULT]") ?? initializeApp();
}

function db(): DbLike {
    const app = adminApp();
    const firestore = getFirestore(app, DATABASE.value());
    return {
        doc: (path) => firestore.doc(path),
        create: async (ref, data) => {
            await firestore.doc(ref.path).create(data);
        },
        delete: async (ref) => {
            await firestore.doc(ref.path).delete();
        },
        runTransaction: (fn) =>
            firestore.runTransaction((tx) =>
                fn({
                    get: async (ref) => {
                        const snap = await tx.get(firestore.doc(ref.path));
                        return { exists: snap.exists, data: () => snap.data() };
                    },
                    update: (ref, data) => {
                        tx.update(firestore.doc(ref.path), data);
                    },
                }),
            ),
        getAll: (refs) => firestore.getAll(...refs.map((r) => firestore.doc(r.path))),
        createAll: async (writes) => {
            const batch = firestore.batch();
            for (const w of writes) {
                batch.create(firestore.doc(w.ref.path), w.data);
            }
            await batch.commit();
        },
    };
}

/** The configuration, or null after an error log: a wrong setting is never retried. */
function config(): Config | null {
    try {
        return configFromParams();
    } catch (err) {
        log().error("invalid settings, nothing written", { error: (err as Error).message });
        return null;
    }
}

const toTimestamp = (date: Date) => Timestamp.fromDate(date);

// retry: a Firestore error is retried; both handlers are safe to run twice.
export const onUserCreatedDoc = onUserCreated({ ...regionOption(), retry: true }, async (event) => {
    const c = config();
    const user = event.data;
    if (!c || !user) {
        return;
    }
    const result = await writeUserDocument(db(), `${c.usersCollection}/${user.uid}`, userToDocument(user, c, toTimestamp), c.onExisting);
    log().info("user document", { result, eventId: event.id });
});

export const onUserDeletedDoc = onUserDeleted({ ...regionOption(), retry: true }, async (event) => {
    const c = config();
    const user = event.data;
    if (!c || !user) {
        return;
    }
    const result = await handleDeleted(db(), `${c.usersCollection}/${user.uid}`, c.onDelete, FieldValue.serverTimestamp());
    log().info("user deleted", { result, eventId: event.id });
});

// Lists the accounts one page per task; one dispatch a second keeps the
// Auth and Firestore load low. Started once by afterFirstDeploy (an empty
// body): it does nothing unless BACKFILL is on.
export const backfillUsers = onTaskDispatched<Partial<PagePayload<BackfillCursor>>>(
    {
        ...regionOption(),
        retryConfig: { maxAttempts: 5, minBackoffSeconds: 30 },
        rateLimits: { maxConcurrentDispatches: 1, maxDispatchesPerSecond: 1 },
        timeoutSeconds: 540,
        memory: "512MiB",
    },
    async (request) => {
        const c = config();
        if (!c) {
            return;
        }
        const started = typeof request.data?.runId === "string";
        if (!started && !c.backfill) {
            log().info("backfill off, nothing to do");
            return;
        }
        const payload: PagePayload<BackfillCursor> = started
            ? { runId: request.data.runId!, page: request.data.page ?? 0, cursor: request.data.cursor ?? null }
            : firstPage<BackfillCursor>(request.id || randomUUID()); // a retried start reuses its run id
        const app = adminApp();
        await backfillPage(c, payload, {
            db: db(),
            auth: getAuth(app),
            queue: getFunctions(app).taskQueue<PagePayload<BackfillCursor>>(queuePath("backfillUsers")),
            log: log(),
            timestamp: toTimestamp,
        });
    },
);

afterFirstDeploy({ task: { function: "backfillUsers" } });
