// Param definitions and the configuration read from them. Values are read in
// configFromParams(), inside the handler, never at module load (the deploy and
// the catalog load this module with an empty environment).
import { defineBoolean, defineInt, defineList, defineSecret, defineString, multiSelect, select } from "firebase-functions/params";
import { CHANGE_TYPES, type ChangeType } from "./payload.js";
import type { ChatFormat } from "./template.js";

export const COLLECTION_PATH = defineString("COLLECTION_PATH", {
    label: "Collection path",
    description:
        "The collection whose documents are watched. Wildcards stand for any id, for example `users/{uid}/orders`; their values reach the payload as `params`. Do not add the document id: `{documentId}` is added for you.",
});

export const DATABASE = defineString("DATABASE", {
    label: "Firestore database",
    description: "The id of the Firestore database that holds the collection.",
    default: "(default)",
});

// Locations as listed by @firebase-function-kits/firestore-send-email 0.0.2-rc.0
// (Apache-2.0), so the installer offers the same choices as the official kits.
export const DATABASE_REGION = defineString("DATABASE_REGION", {
    label: "Firestore database location",
    description:
        "Where the Firestore database is located (see the Firestore page of the Google Cloud console). The function deploys to the Cloud Run region of this location.",
    input: select({
        "Multi-region (Europe - Belgium and Netherlands)": "eur3",
        "Multi-region (United States)": "nam5",
        "Multi-region (Iowa, North Virginia, and Oklahoma)": "nam7",
        "Iowa (us-central1)": "us-central1",
        "Oregon (us-west1)": "us-west1",
        "Los Angeles (us-west2)": "us-west2",
        "Salt Lake City (us-west3)": "us-west3",
        "Las Vegas (us-west4)": "us-west4",
        "South Carolina (us-east1)": "us-east1",
        "Northern Virginia (us-east4)": "us-east4",
        "Columbus (us-east5)": "us-east5",
        "Dallas (us-south1)": "us-south1",
        "Montreal (northamerica-northeast1)": "northamerica-northeast1",
        "Toronto (northamerica-northeast2)": "northamerica-northeast2",
        "Queretaro (northamerica-south1)": "northamerica-south1",
        "Sao Paulo (southamerica-east1)": "southamerica-east1",
        "Santiago (southamerica-west1)": "southamerica-west1",
        "Belgium (europe-west1)": "europe-west1",
        "London (europe-west2)": "europe-west2",
        "Frankfurt (europe-west3)": "europe-west3",
        "Netherlands (europe-west4)": "europe-west4",
        "Zurich (europe-west6)": "europe-west6",
        "Milan (europe-west8)": "europe-west8",
        "Paris (europe-west9)": "europe-west9",
        "Berlin (europe-west10)": "europe-west10",
        "Turin (europe-west12)": "europe-west12",
        "Madrid (europe-southwest1)": "europe-southwest1",
        "Finland (europe-north1)": "europe-north1",
        "Stockholm (europe-north2)": "europe-north2",
        "Warsaw (europe-central2)": "europe-central2",
        "Doha (me-central1)": "me-central1",
        "Dammam (me-central2)": "me-central2",
        "Tel Aviv (me-west1)": "me-west1",
        "Mumbai (asia-south1)": "asia-south1",
        "Delhi (asia-south2)": "asia-south2",
        "Singapore (asia-southeast1)": "asia-southeast1",
        "Jakarta (asia-southeast2)": "asia-southeast2",
        "Taiwan (asia-east1)": "asia-east1",
        "Hong Kong (asia-east2)": "asia-east2",
        "Tokyo (asia-northeast1)": "asia-northeast1",
        "Osaka (asia-northeast2)": "asia-northeast2",
        "Seoul (asia-northeast3)": "asia-northeast3",
        "Sydney (australia-southeast1)": "australia-southeast1",
        "Melbourne (australia-southeast2)": "australia-southeast2",
        "Johannesburg (africa-south1)": "africa-south1",
    }),
});

export const WEBHOOK_URL = defineSecret("WEBHOOK_URL", {
    label: "Webhook URL",
    description: "The HTTPS address that receives the changes. Kept in Secret Manager: a Slack or Discord webhook URL lets anyone post to your channel.",
});

export const EVENTS = defineList("EVENTS", {
    label: "Changes to send",
    description: "Which changes are sent.",
    default: [...CHANGE_TYPES],
    input: multiSelect({ "Document created": "created", "Document updated": "updated", "Document deleted": "deleted" }),
});

export const FORMAT = defineString("FORMAT", {
    label: "Format",
    description: "JSON sends the whole change (signed when a signing secret is set); Slack and Discord send a message built from the message template.",
    default: "json",
    input: select({ JSON: "json", Slack: "slack", Discord: "discord" }),
});

export const MESSAGE_TEMPLATE = defineString("MESSAGE_TEMPLATE", {
    label: "Message template (Slack and Discord)",
    description:
        "The message text. `{{type}}`, `{{path}}`, `{{id}}`, `{{params.<wildcard>}}`, `{{after.<field>}}` and `{{before.<field>}}` are replaced by their values. Empty: `Document {{type}}: {{path}}`.",
    default: "",
});

export const WATCH_FIELDS = defineList("WATCH_FIELDS", {
    label: "Watched fields",
    description: "Send an update only when one of these fields changed (`status`, `address.city`). Empty: every update. Created and deleted documents are always sent.",
    default: [],
});

export const INCLUDE_BEFORE = defineBoolean("INCLUDE_BEFORE", {
    label: "Include the previous document",
    description: "JSON format: add the document as it was before the change (`before`).",
    default: false,
});

export const SIGNING_SECRET = defineSecret("SIGNING_SECRET", {
    label: "Signing secret",
    description: "A random string your endpoint shares to check the X-Fuego-Signature header. Enter `none` to send unsigned requests.",
});

export const MAX_EVENT_AGE_MINUTES = defineInt("MAX_EVENT_AGE_MINUTES", {
    label: "Maximum event age (minutes)",
    description: "A change older than this is not sent, even when its delivery is retried: an endpoint that was down gets no storm of old changes. 0 sends every change.",
    default: 60,
});

export type Format = "json" | ChatFormat;

export interface Config {
    collectionPath: string;
    webhookUrl: string;
    events: ChangeType[];
    format: Format;
    messageTemplate: string;
    /** Field paths as written in WATCH_FIELDS. */
    watchFields: string[];
    includeBefore: boolean;
    signingSecret: string;
    maxEventAgeMinutes: number;
}

/** Reads the params; unknown events and formats fall back to the defaults. */
export function configFromValues(v: {
    collectionPath: string;
    webhookUrl: string;
    events: string[];
    format: string;
    messageTemplate: string;
    watchFields: string[];
    includeBefore: boolean;
    signingSecret: string;
    maxEventAgeMinutes: number;
}): Config {
    const events = v.events.map((e) => e.trim().toLowerCase()).filter((e): e is ChangeType => (CHANGE_TYPES as string[]).includes(e));
    const format = v.format.trim().toLowerCase();
    return {
        collectionPath: v.collectionPath,
        webhookUrl: v.webhookUrl.trim(),
        events,
        format: format === "slack" || format === "discord" ? format : "json",
        messageTemplate: v.messageTemplate,
        watchFields: v.watchFields.map((f) => f.trim()).filter((f) => f !== ""),
        includeBefore: v.includeBefore,
        signingSecret: v.signingSecret,
        maxEventAgeMinutes: Math.max(0, v.maxEventAgeMinutes),
    };
}

/**
 * A list param's value. `firebase deploy` hands a list to the function as a
 * JSON array, which ListParam.value() parses; the Functions emulator of
 * firebase-tools 15.34.1 passes the `.env` text as written (`created,updated`),
 * on which value() throws. Read that form as a comma-separated list.
 */
export function listValue(param: { name: string; value(): string[] }, env: NodeJS.ProcessEnv = process.env): string[] {
    try {
        return param.value();
    } catch {
        const raw = env[param.name] ?? "";
        return raw.trim() === "" ? [] : raw.split(",");
    }
}

/** The configuration of a run. Call it inside a handler. */
export function configFromParams(): Config {
    return configFromValues({
        collectionPath: COLLECTION_PATH.value(),
        webhookUrl: WEBHOOK_URL.value(),
        events: listValue(EVENTS),
        format: FORMAT.value(),
        messageTemplate: MESSAGE_TEMPLATE.value(),
        watchFields: listValue(WATCH_FIELDS),
        includeBefore: INCLUDE_BEFORE.value(),
        signingSecret: SIGNING_SECRET.value(),
        maxEventAgeMinutes: MAX_EVENT_AGE_MINUTES.value(),
    });
}
