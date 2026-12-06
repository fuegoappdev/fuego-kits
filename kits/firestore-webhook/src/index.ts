// The kit's deploy surface: params, roles, APIs and the exported function,
// nothing else. No Admin SDK call, no param.value() and no network here.
import { onDocumentWritten } from "firebase-functions/firestore";
import { expr } from "firebase-functions/params";
import { requiresAPI, requiresRole } from "firebase-functions/v2";
import { instanceId, kitLogger } from "../../_common/src/log.js";
import { regionOption } from "../../_common/src/region.js";
import { COLLECTION_PATH, configFromParams, DATABASE, SIGNING_SECRET, WEBHOOK_URL } from "./config.js";
import { handleChange } from "./lib.js";

export const KIT_ID = "firestore-webhook";

// A 2nd gen Firestore trigger is delivered by Eventarc to the function's Cloud
// Run service: the function's service account receives the event and invokes
// the service. No database role: the event carries the document.
requiresRole("roles/eventarc.eventReceiver");
requiresRole("roles/run.invoker");
requiresAPI("firestore.googleapis.com", "Delivers the changes of the watched Firestore collection.");

export const onDocumentChange = onDocumentWritten(
    {
        ...regionOption(),
        document: expr`${COLLECTION_PATH}/{documentId}`,
        database: DATABASE,
        // A failed delivery (network, timeout, 408, 429, 5xx) throws and is
        // retried for up to 24 hours; MAX_EVENT_AGE_MINUTES cuts it shorter.
        retry: true,
        // Both secrets are always bound: a deploy asks for every bound secret,
        // so "no signing" is the value `none`, not a missing secret.
        secrets: [WEBHOOK_URL, SIGNING_SECRET],
    },
    async (event) => {
        await handleChange(event, configFromParams(), {
            fetch: globalThis.fetch,
            now: Date.now,
            log: kitLogger({ kit: KIT_ID, instance: instanceId() }),
            allowHttp: process.env.FUNCTIONS_EMULATOR === "true",
        });
    },
);
