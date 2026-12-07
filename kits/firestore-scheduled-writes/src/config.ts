// Param definitions and the configuration read from them. Values are read in
// configFromParams(), inside the handler, never at module load (the deploy and
// the catalog load this module with an empty environment).
import { defineInt, defineList, defineString, select } from "firebase-functions/params";
import { listValue } from "../../_common/src/params.js";
import { cleanPrefixes } from "./queue.js";

export const QUEUE_COLLECTION = defineString("QUEUE_COLLECTION", {
    label: "Queue collection",
    description: "The collection where scheduled writes are queued. Lock it with security rules: whoever can write to it can write to every allowed target.",
    default: "scheduled_writes",
});

export const DATABASE = defineString("DATABASE", {
    label: "Firestore database",
    description: "The id of the Firestore database that holds the queue and the targets.",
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

export const ALLOWED_TARGET_PREFIXES = defineList("ALLOWED_TARGET_PREFIXES", {
    label: "Allowed target paths",
    description:
        "The collections (or document paths) queued writes may go to, matched on whole path segments: `posts` allows `posts/abc`, not `posts-private/abc`. `*` allows every path but the queue itself. Required.",
});

export const SCHEDULE = defineString("SCHEDULE", {
    label: "Schedule",
    description: "How often due writes are delivered, as a Cloud Scheduler schedule (`every 1 minutes`, `every 5 minutes`, or a cron expression).",
    default: "every 1 minutes",
});

export const BATCH_SIZE = defineInt("BATCH_SIZE", {
    label: "Batch size",
    description: "How many due writes are read per query. A run reads batch after batch for up to 45 seconds.",
    default: 100,
});

export const AFTER_DELIVERY = defineString("AFTER_DELIVERY", {
    label: "After delivery",
    description: "Keep a delivered queue document (marked `delivered`) or delete it. Expired and failed ones are always kept.",
    default: "keep",
    input: select({ "Keep it, marked delivered": "keep", "Delete it": "delete" }),
});

export const DELIVERED_AT_FIELD = defineString("DELIVERED_AT_FIELD", {
    label: "Delivery time field",
    description: "A field set on the target document to the server time of the delivery (`publishedAt`). Empty: none.",
    default: "",
});

export const LEASE_SECONDS = defineInt("LEASE_SECONDS", {
    label: "Lease (seconds)",
    description: "How long a run holds a queue document it claimed. A run that fails leaves the document to the next run once the lease is over.",
    default: 120,
});

export interface Config {
    queueCollection: string;
    allowedPrefixes: string[];
    batchSize: number;
    afterDelivery: "keep" | "delete";
    /** Empty: no field is stamped. */
    deliveredAtField: string;
    leaseSeconds: number;
}

/** Reads the params; values out of range fall back to sane ones. */
export function configFromValues(v: {
    queueCollection: string;
    allowedPrefixes: string[];
    batchSize: number;
    afterDelivery: string;
    deliveredAtField: string;
    leaseSeconds: number;
}): Config {
    return {
        queueCollection: v.queueCollection.trim().replace(/^\/+|\/+$/g, "") || "scheduled_writes",
        allowedPrefixes: cleanPrefixes(v.allowedPrefixes),
        batchSize: Math.min(500, Math.max(1, Math.floor(v.batchSize) || 100)),
        afterDelivery: v.afterDelivery.trim().toLowerCase() === "delete" ? "delete" : "keep",
        deliveredAtField: v.deliveredAtField.trim(),
        leaseSeconds: Math.max(60, Math.floor(v.leaseSeconds) || 120),
    };
}

/** The configuration of a run. Call it inside a handler. */
export function configFromParams(): Config {
    return configFromValues({
        queueCollection: QUEUE_COLLECTION.value(),
        allowedPrefixes: listValue(ALLOWED_TARGET_PREFIXES),
        batchSize: BATCH_SIZE.value(),
        afterDelivery: AFTER_DELIVERY.value(),
        deliveredAtField: DELIVERED_AT_FIELD.value(),
        leaseSeconds: LEASE_SECONDS.value(),
    });
}
