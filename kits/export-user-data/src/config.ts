// Param definitions and the configuration read from them.
//
// Params are only defined here; their values are read in configFromParams(),
// which is called inside a handler, never at module load (the deploy and the
// catalog load this module with an empty environment).
//
// The path settings are named and written like Delete User Data's
// (comma-separated, `{UID}`, `{DEFAULT}`), so the two kits are configured alike.
import { BUCKET_PICKER, defineBoolean, defineInt, defineString, select, storageBucket } from "firebase-functions/params";
import { splitList } from "./paths.js";

export const FIRESTORE_PATHS = defineString("FIRESTORE_PATHS", {
    label: "Cloud Firestore paths",
    description:
        "Documents and collections that hold the user's data, separated by commas. Use {UID} for the user's id: users/{UID},users/{UID}/orders. A path with an even number of segments is a document, an odd number a collection (its documents, not their subcollections). Leave empty if you don't use Cloud Firestore.",
    default: "",
    input: { text: { example: "users/{UID},users/{UID}/orders" } },
});

export const FIRESTORE_QUERIES = defineString("FIRESTORE_QUERIES", {
    label: "Cloud Firestore queries",
    description:
        "Collections whose documents name the user in a field, as collection:field separated by commas: orders:userId exports every document of orders whose userId equals the user's id. Leave empty for none.",
    default: "",
    input: { text: { example: "orders:userId,comments:authorId" } },
});

export const DATABASE = defineString("DATABASE", {
    label: "Firestore database",
    description: "The id of the Firestore database that holds the user's data and the export status documents.",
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

export const SELECTED_DATABASE_INSTANCE = defineString("SELECTED_DATABASE_INSTANCE", {
    label: "Realtime Database instance",
    description: "The id of the Realtime Database instance that holds the user's data (just the id, not the URL). Leave empty for the project's default instance.",
    default: "",
    input: {
        text: {
            example: "my-instance",
            validationRegex: "^(?:[^\\.\\$\\#\\]\\[\\/\\x00-\\x1F\\x7F]+|)$",
            validationErrorMessage: "Enter just the instance id, not the database URL.",
        },
    },
});

export const SELECTED_DATABASE_LOCATION = defineString("SELECTED_DATABASE_LOCATION", {
    label: "Realtime Database location",
    description: "Where the Realtime Database instance is located.",
    default: "us-central1",
    input: select({ "United States": "us-central1", Belgium: "europe-west1", Singapore: "asia-southeast1" }),
});

export const RTDB_PATHS = defineString("RTDB_PATHS", {
    label: "Realtime Database paths",
    description: "Paths in the Realtime Database that hold the user's data, separated by commas. Use {UID} for the user's id: users/{UID},scores/{UID}. Leave empty if you don't use the Realtime Database.",
    default: "",
    input: { text: { example: "users/{UID},scores/{UID}" } },
});

export const STORAGE_PATHS = defineString("STORAGE_PATHS", {
    label: "Cloud Storage paths",
    description:
        "Files or folders in Cloud Storage that hold the user's data, separated by commas, each starting with its bucket. Use {UID} for the user's id and {DEFAULT} for the default bucket: {DEFAULT}/avatars/{UID}.png,{DEFAULT}/uploads/{UID}. Leave empty if you don't use Cloud Storage.",
    default: "",
    input: { text: { example: "{DEFAULT}/uploads/{UID},my-app-logs/{UID}-logs.txt" } },
});

export const INCLUDE_AUTH_RECORD = defineBoolean("INCLUDE_AUTH_RECORD", {
    label: "Include the Authentication record",
    description: "Adds the user's Authentication record (email, providers, sign-in times, custom claims) as auth.json. The password hash and salt are never exported.",
    default: true,
});

export const OUTPUT_BUCKET = defineString("OUTPUT_BUCKET", {
    label: "Output bucket",
    description: "The Cloud Storage bucket the exports are written to.",
    default: storageBucket,
    input: BUCKET_PICKER,
});

export const OUTPUT_PREFIX = defineString("OUTPUT_PREFIX", {
    label: "Output folder",
    description: "The folder of the output bucket that holds the exports: <folder>/<user id>/<export id>. Expired exports are deleted from it, and nothing outside it.",
    default: "user-exports",
    input: { text: { validationRegex: "^[A-Za-z0-9_-]+(/[A-Za-z0-9_-]+)*$", validationErrorMessage: "Letters, digits, _ and -, folders separated by /." } },
});

export const ZIP = defineBoolean("ZIP", {
    label: "One zip file",
    description: "Writes each export as one .zip file. Turn off to write a folder of files instead.",
    default: true,
});

export const EXPORTS_COLLECTION = defineString("EXPORTS_COLLECTION", {
    label: "Exports collection",
    description:
        "The Firestore collection of the export status documents. An admin starts an export by creating a document here with just a uid field. Your security rules must not let clients create documents in it.",
    default: "user_exports",
    input: { text: { validationRegex: "^[^/]+(/[^/]+/[^/]+)*$", validationErrorMessage: "A collection path (odd number of segments)." } },
});

export const RETENTION_DAYS = defineInt("RETENTION_DAYS", {
    label: "Days an export is kept",
    description: "Exports are deleted this many days after they finish.",
    default: 7,
});

export const MIN_INTERVAL_HOURS = defineInt("MIN_INTERVAL_HOURS", {
    label: "Hours between a user's exports",
    description: "A user can ask for a new export this many hours after their last one started. Admin requests are not limited.",
    default: 24,
});

export const ENFORCE_APP_CHECK = defineBoolean("ENFORCE_APP_CHECK", {
    label: "Require App Check",
    description: "Refuses requests to requestExport that carry no valid App Check token.",
    default: false,
});

export interface Config {
    firestorePaths: string[];
    firestoreQueries: string[];
    databaseInstance: string;
    databaseLocation: string;
    rtdbPaths: string[];
    storagePaths: string[];
    includeAuth: boolean;
    outputBucket: string;
    outputPrefix: string;
    zip: boolean;
    exportsCollection: string;
    retentionDays: number;
    minIntervalHours: number;
}

/** The configuration of a run. Call it inside a handler. */
export function configFromParams(): Config {
    return {
        firestorePaths: splitList(FIRESTORE_PATHS.value()),
        firestoreQueries: splitList(FIRESTORE_QUERIES.value()),
        databaseInstance: SELECTED_DATABASE_INSTANCE.value().trim(),
        databaseLocation: SELECTED_DATABASE_LOCATION.value().trim(),
        rtdbPaths: splitList(RTDB_PATHS.value()),
        storagePaths: splitList(STORAGE_PATHS.value()),
        includeAuth: INCLUDE_AUTH_RECORD.value(),
        outputBucket: OUTPUT_BUCKET.value().trim(),
        outputPrefix: OUTPUT_PREFIX.value().trim().replace(/^\/+|\/+$/g, "") || "user-exports",
        zip: ZIP.value(),
        exportsCollection: EXPORTS_COLLECTION.value().trim(),
        retentionDays: Math.max(1, RETENTION_DAYS.value()),
        minIntervalHours: Math.max(0, MIN_INTERVAL_HOURS.value()),
    };
}

/** The Realtime Database URL of an instance, or null for the project's default. */
export function databaseURL(instance: string, location: string): string | null {
    if (instance === "") return null;
    if (location === "" || location === "us-central1") return `https://${instance}.firebaseio.com`;
    return `https://${instance}.${location}.firebasedatabase.app`;
}
