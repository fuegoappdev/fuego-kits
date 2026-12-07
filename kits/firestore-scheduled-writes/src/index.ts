// The kit's deploy surface: params, roles, APIs and the exported function,
// nothing else. No Admin SDK call, no param.value() and no network here: the
// Admin SDK starts on the first run.
import { randomUUID } from "node:crypto";
import { onSchedule } from "firebase-functions/scheduler";
import { requiresAPI, requiresRole } from "firebase-functions/v2";
import { instanceId, kitLogger } from "../../_common/src/log.js";
import { regionOption } from "../../_common/src/region.js";
import { configFromParams, DATABASE, SCHEDULE } from "./config.js";
import { type Db, deliverDue } from "./lib.js";

export const KIT_ID = "firestore-scheduled-writes";

// The queue query, the claim and delivery transactions, and the target writes
// (Firestore runQuery, beginTransaction, commit).
requiresRole("roles/datastore.user");
// Cloud Scheduler invokes deliverWrites as the kit's service account.
requiresRole("roles/run.invoker");
requiresAPI("firestore.googleapis.com", "Reads the queue and writes the scheduled documents.");

/** Delivers the queued writes whose time has come. */
export const deliverWrites = onSchedule({ ...regionOption(), schedule: SCHEDULE.toCEL(), timeoutSeconds: 60 }, async () => {
    const config = configFromParams();
    const { getApps, initializeApp } = await import("firebase-admin/app");
    const { FieldValue, getFirestore, Timestamp } = await import("firebase-admin/firestore");
    // The default app: another app of the same process may exist under its own name.
    if (!getApps().some((a) => a.name === "[DEFAULT]")) initializeApp();
    const db = getFirestore(DATABASE.value());
    await deliverDue(config, {
        db: db as unknown as Db,
        fields: { delete: () => FieldValue.delete(), serverTimestamp: () => FieldValue.serverTimestamp(), timestamp: (ms) => Timestamp.fromMillis(ms) },
        now: () => Date.now(),
        log: kitLogger({ kit: KIT_ID, instance: instanceId() }),
        runId: randomUUID(),
    });
});
