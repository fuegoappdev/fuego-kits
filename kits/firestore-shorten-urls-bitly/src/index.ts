/*
 * Copyright 2019 Google LLC
 * Modified by Fuego, 2026: a function kit. The trigger is declared with
 * params, roles and APIs; the Admin SDK, the configuration and the event
 * channel start on the first event instead of at module load.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *    https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// The kit's deploy surface: params, roles, APIs and the exported function,
// nothing else. No Admin SDK call, no param.value() and no network here.
import { onDocumentWritten } from "firebase-functions/firestore";
import { expr } from "firebase-functions/params";
import { requiresAPI, requiresRole } from "firebase-functions/v2";
import { regionOption } from "../../_common/src/region.js";
import { BITLY_ACCESS_TOKEN, COLLECTION_PATH, configFromParams, DATABASE } from "./config.js";
import * as events from "./events.js";
import { BITLY_API_URL, FirestoreBitlyUrlShortener, handleWrite } from "./lib.js";
import * as logs from "./logs.js";

export const KIT_ID = "firestore-shorten-urls-bitly";

// The transaction that writes the short URL back.
requiresRole("roles/datastore.user");
// A 2nd gen Firestore trigger is delivered by Eventarc to the function's Cloud
// Run service: the function's service account receives the event and invokes
// the service.
requiresRole("roles/eventarc.eventReceiver");
requiresRole("roles/run.invoker");
// The custom events (src/events.ts) of an instance migrated with events
// enabled. The Extensions platform granted publishing on the channel by
// itself; a kit gets no such grant (the official kits declare it too).
requiresRole("roles/eventarc.publisher");
requiresAPI("firestore.googleapis.com", "Writes the shortened URLs back to Cloud Firestore.");

let shortener: Promise<FirestoreBitlyUrlShortener> | undefined;

/** The shortener of this instance, started on the first event. */
function getShortener(): Promise<FirestoreBitlyUrlShortener> {
    shortener ??= startShortener().catch((err) => {
        shortener = undefined;
        throw err;
    });
    return shortener;
}

async function startShortener(): Promise<FirestoreBitlyUrlShortener> {
    const { getApps, initializeApp } = await import("firebase-admin/app");
    const { getFirestore } = await import("firebase-admin/firestore");
    // The default app by name: another function of the same codebase may have
    // started a named app in this process.
    if (!getApps().some((app) => app.name === "[DEFAULT]")) initializeApp();

    const config = configFromParams();
    logs.configure(config);
    // Only the emulator test points the kit at a fake Bitly.
    const bitlyApiUrl =
        process.env.FUNCTIONS_EMULATOR === "true" && process.env.FUEGO_KIT_BITLY_API_URL ? process.env.FUEGO_KIT_BITLY_API_URL : BITLY_API_URL;
    const started = new FirestoreBitlyUrlShortener(config.urlFieldName, config.shortUrlFieldName, config.bitlyAccessToken, {
        firestore: getFirestore(config.database),
        events,
        fetch: globalThis.fetch,
        bitlyApiUrl,
    });
    logs.init();
    events.setupEventChannel();
    return started;
}

export const fsurlshortener = onDocumentWritten(
    {
        ...regionOption(),
        document: expr`${COLLECTION_PATH}/{documentId}`,
        database: DATABASE,
        timeoutSeconds: 120,
        secrets: [BITLY_ACCESS_TOKEN],
    },
    async (event) => {
        await handleWrite(event, await getShortener(), events);
    },
);
