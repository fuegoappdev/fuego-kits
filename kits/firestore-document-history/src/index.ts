// The kit's deploy surface: params, roles, APIs and the exported function,
// nothing else. No Admin SDK call, no param.value() and no network here.
import { getApps, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { onDocumentWrittenWithAuthContext } from "firebase-functions/firestore";
import { expr } from "firebase-functions/params";
import { requiresAPI, requiresRole } from "firebase-functions/v2";
import { instanceId, kitLogger } from "../../_common/src/log.js";
import { regionOption } from "../../_common/src/region.js";
import { COLLECTION_PATH, configFromParams, DATABASE } from "./config.js";
import { type HistoryDb, recordChange } from "./lib.js";

export const KIT_ID = "firestore-document-history";

// recordChange: creates the history entry (create on the event id).
requiresRole("roles/datastore.user");
// A 2nd gen Firestore trigger is delivered by Eventarc to the function's Cloud
// Run service: the function's service account receives the event and invokes it.
requiresRole("roles/eventarc.eventReceiver");
requiresRole("roles/run.invoker");
requiresAPI("firestore.googleapis.com", "Delivers the changes of the collection and holds their history.");

function historyDb(): HistoryDb {
    // The default app by name: another function of the same codebase may have
    // started a named app in this process, with its own options.
    const app = getApps().find((a) => a.name === "[DEFAULT]") ?? initializeApp();
    const firestore = getFirestore(app, DATABASE.value());
    return {
        create: async (path, data) => {
            await firestore.doc(path).create(data);
        },
    };
}

export const recordDocumentChange = onDocumentWrittenWithAuthContext(
    {
        ...regionOption(),
        document: expr`${COLLECTION_PATH}/{documentId}`,
        database: DATABASE,
        // A failed write throws and the event is delivered again; the entry's
        // id is the event id, so a second delivery adds nothing.
        retry: true,
    },
    async (event) => {
        await recordChange(event, configFromParams(), historyDb(), kitLogger({ kit: KIT_ID, instance: instanceId() }));
    },
);
