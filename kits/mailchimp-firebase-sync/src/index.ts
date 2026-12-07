/*
 * Copyright 2019 Google LLC
 * Modified by Fuego, 2026: a function kit. The five functions of index.js as
 * 2nd gen triggers (Auth user created and deleted, Firestore document
 * written on the three watch paths of extension.yaml), declared with params,
 * roles and APIs; the Mailchimp client and the configuration start on the
 * first event instead of at module load.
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

// The kit's deploy surface: params, roles, APIs and the exported functions,
// nothing else. No param.value() and no network here.
import { onDocumentWritten } from "firebase-functions/firestore";
import { onUserCreated, onUserDeleted } from "firebase-functions/identity";
import { expr } from "firebase-functions/params";
import { requiresAPI, requiresRole } from "firebase-functions/v2";
import { regionOption } from "../../_common/src/region.js";
import { configFromParams, MAILCHIMP_MEMBER_EVENTS_WATCH_PATH, MAILCHIMP_MEMBER_TAGS_WATCH_PATH, MAILCHIMP_MERGE_FIELDS_WATCH_PATH } from "./config.js";
import { type Api, createApi, type MailchimpClient } from "./lib.js";

export const KIT_ID = "mailchimp-firebase-sync";

// The 2nd gen triggers are delivered by Eventarc to each function's Cloud Run
// service: the function's service account receives the event and invokes the
// service. Nothing reads Firestore or Auth: the events carry the document and
// the user.
requiresRole("roles/eventarc.eventReceiver");
requiresRole("roles/run.invoker");
requiresAPI("identitytoolkit.googleapis.com", "Firebase Authentication: the user created and deleted events.");
requiresAPI("firestore.googleapis.com", "The Cloud Firestore writes that drive member tags, merge fields and member events.");

let api: Promise<Api> | undefined;

/** The handlers of this instance, started on the first event. */
function getApi(): Promise<Api> {
    api ??= startApi().catch((err) => {
        api = undefined;
        throw err;
    });
    return api;
}

async function startApi(): Promise<Api> {
    const mailchimp = ((await import("@mailchimp/mailchimp_marketing")) as { default: MailchimpClient & { basePath: string } }).default;
    // Only the emulator test points the kit at a fake Mailchimp.
    if (process.env.FUNCTIONS_EMULATOR === "true" && process.env.FUEGO_KIT_MAILCHIMP_API_URL) {
        mailchimp.basePath = process.env.FUEGO_KIT_MAILCHIMP_API_URL;
    }
    const started = createApi(mailchimp);
    started.init(configFromParams());
    return started;
}

export const addUserToList = onUserCreated({}, async (event) => {
    await (await getApi()).addUserToList(event.data);
});

export const removeUserFromList = onUserDeleted({}, async (event) => {
    await (await getApi()).removeUserFromList(event.data);
});

export const memberTagsHandler = onDocumentWritten(
    { ...regionOption(), document: expr`${MAILCHIMP_MEMBER_TAGS_WATCH_PATH}/{documentId}`, database: "(default)" },
    async (event) => {
        if (!event.data) return;
        await (await getApi()).memberTagsHandler(event.data);
    },
);

export const mergeFieldsHandler = onDocumentWritten(
    { ...regionOption(), document: expr`${MAILCHIMP_MERGE_FIELDS_WATCH_PATH}/{documentId}`, database: "(default)" },
    async (event) => {
        if (!event.data) return;
        await (await getApi()).mergeFieldsHandler(event.data);
    },
);

export const memberEventsHandler = onDocumentWritten(
    { ...regionOption(), document: expr`${MAILCHIMP_MEMBER_EVENTS_WATCH_PATH}/{documentId}`, database: "(default)" },
    async (event) => {
        if (!event.data) return;
        await (await getApi()).memberEventsHandler(event.data);
    },
);
