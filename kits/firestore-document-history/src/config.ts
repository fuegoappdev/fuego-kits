// Param definitions and the configuration read from them. Values are read in
// configFromParams(), inside the handler, never at module load (the deploy and
// the catalog load this module with an empty environment).
import { defineInt, defineList, defineString, select } from "firebase-functions/params";
import { listValue } from "../../_common/src/params.js";

export const COLLECTION_PATH = defineString("COLLECTION_PATH", {
    label: "Collection path",
    description:
        "The collection whose documents get a history. Wildcards stand for any id, for example `users/{uid}/orders`. Do not add the document id: `{documentId}` is added for you.",
});

export const DATABASE = defineString("DATABASE", {
    label: "Firestore database",
    description: "The id of the Firestore database that holds the collection. The history is written to the same database.",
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

export const HISTORY_LOCATION = defineString("HISTORY_LOCATION", {
    label: "Where the history goes",
    description:
        "Subcollection keeps each document's history under the document (`<document>/_history/<entry>`). Collection keeps every entry in one top-level collection, with `path`, `collection` and `documentId` fields to query it.",
    default: "subcollection",
    input: select({ "A subcollection of each document": "subcollection", "One top-level collection": "collection" }),
});

export const HISTORY_NAME = defineString("HISTORY_NAME", {
    label: "History collection name",
    description: "The id of the history collection (the subcollection, or the top-level collection). Documents inside a collection with this id are never recorded.",
    default: "_history",
});

export const STORE = defineString("STORE", {
    label: "What each entry keeps",
    description:
        "After keeps the document as it is after the change. Before and after also keeps it as it was (about twice the storage). Changed fields keeps only the new values of the fields that changed (`changes`) and the names of the removed ones (`removedFields`).",
    default: "after",
    input: select({ After: "after", "Before and after": "before-and-after", "Changed fields": "changed-fields" }),
});

export const IGNORE_FIELDS = defineList("IGNORE_FIELDS", {
    label: "Ignored fields",
    description:
        "Fields whose changes alone record nothing, such as `updatedAt` or `stats.views` (a dot goes down into a map). They are still stored when something else changed. Empty: every change is recorded.",
    default: [],
});

export const RETENTION_DAYS = defineInt("RETENTION_DAYS", {
    label: "Retention (days)",
    description:
        "Sets `expireAt` on each entry, this many days after the change. Entries are deleted only once you turn on a TTL policy on `expireAt` (see the README). 0 keeps entries for ever and sets no `expireAt`.",
    default: 0,
});

export type HistoryLocation = "subcollection" | "collection";
export type Store = "after" | "before-and-after" | "changed-fields";

export interface Config {
    historyLocation: HistoryLocation;
    historyName: string;
    store: Store;
    /** Field paths as segment lists. */
    ignoreFields: string[][];
    retentionDays: number;
}

/** Reads the params; unknown choices fall back to the defaults. */
export function configFromValues(v: { historyLocation: string; historyName: string; store: string; ignoreFields: string[]; retentionDays: number }): Config {
    const location = v.historyLocation.trim().toLowerCase();
    const store = v.store.trim().toLowerCase();
    const name = v.historyName.trim();
    return {
        historyLocation: location === "collection" ? "collection" : "subcollection",
        historyName: name === "" || name.includes("/") ? "_history" : name,
        store: store === "before-and-after" || store === "changed-fields" ? store : "after",
        ignoreFields: v.ignoreFields
            .map((f) => f.trim())
            .filter((f) => f !== "")
            .map((f) => f.split(".").map((s) => s.trim())),
        retentionDays: Math.max(0, Math.floor(v.retentionDays)),
    };
}

/** The configuration of a run. Call it inside a handler. */
export function configFromParams(): Config {
    return configFromValues({
        historyLocation: HISTORY_LOCATION.value(),
        historyName: HISTORY_NAME.value(),
        store: STORE.value(),
        ignoreFields: listValue(IGNORE_FIELDS),
        retentionDays: RETENTION_DAYS.value(),
    });
}
