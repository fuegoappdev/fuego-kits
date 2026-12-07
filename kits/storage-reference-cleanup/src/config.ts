// Param definitions and the configuration read from them. Values are read in
// configFromParams(), inside a handler, never at module load (the deploy and
// the catalog load this module with an empty environment).
import { BUCKET_PICKER, defineBoolean, defineInt, defineList, defineString, select, storageBucket } from "firebase-functions/params";
import { MODE_OPTIONS, parseMode } from "../../_common/src/mode.js";
import { listValue } from "../../_common/src/params.js";
import type { Config } from "./lib.js";

export const COLLECTION_PATH = defineString("COLLECTION_PATH", {
    label: "Collection path",
    description:
        "The collection whose deleted documents take their files with them. Wildcards stand for any id, for example `users/{uid}/posts`. Do not add the document id: `{documentId}` is added for you.",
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

// As @firebase-function-kits/storage-resize-images declares IMG_BUCKET, so the
// installer shows the same bucket picker, with the project's default bucket.
export const BUCKET = defineString("BUCKET", {
    label: "Cloud Storage bucket",
    description: "The bucket the files are deleted from. A reference to any other bucket is left alone.",
    default: storageBucket,
    input: BUCKET_PICKER,
});

export const FILE_FIELDS = defineList("FILE_FIELDS", {
    label: "File fields",
    description:
        "The document fields that point to files, for example `photo`, `gallery` or `images.cover`. A field may hold one reference or an array of them: " +
        "`gs://bucket/path`, a Firebase download URL, a `storage.googleapis.com` URL or a bare path such as `posts/p1/photo.png`. Empty: none.",
    default: [],
});

export const PREFIX_TEMPLATE = defineString("PREFIX_TEMPLATE", {
    label: "Folder of each document",
    description:
        "Also delete every file under this folder, built from the document's path, for example `posts/{documentId}/`. " +
        "It must end with `/` and hold `{documentId}`; other wildcards come from the collection path. Empty: no folder.",
    default: "",
});

export const ALLOWED_PREFIX = defineString("ALLOWED_PREFIX", {
    label: "Only inside this folder",
    description: "Files outside this folder are never deleted, whatever the document says, for example `uploads/`. Empty: the whole bucket.",
    default: "",
});

export const ON_UPDATE = defineBoolean("ON_UPDATE", {
    label: "Also on updates",
    description:
        "Yes: when an update removes a reference from the file fields, delete that file too. " +
        "The update function is deployed either way and runs (briefly) on every update of the collection: that is one invocation per update, billed even when this is No.",
    default: false,
});

export const MODE = defineString("MODE", {
    label: "Mode",
    description:
        "Simulate logs the files it would delete and deletes nothing. Enforce deletes them. Turn on the bucket's soft delete before you switch to Enforce.",
    default: "simulate",
    input: { select: { options: [...MODE_OPTIONS] } },
});

export const MAX_OBJECTS_PER_DOCUMENT = defineInt("MAX_OBJECTS_PER_DOCUMENT", {
    label: "Most files per document",
    description:
        "A deleted document removes at most this many files, its references and its folder together. Past it the kit stops with an error in the logs and the rest stay.",
    default: 1000,
    input: { text: { validationRegex: "^[1-9][0-9]{0,6}$", validationErrorMessage: "Enter a whole number, 1 or more." } },
});

/** The configuration of a run. Call it inside a handler. */
export function configFromParams(): Config {
    return {
        mode: parseMode(MODE.value()),
        collectionPath: COLLECTION_PATH.value(),
        bucket: BUCKET.value().trim(),
        fileFields: listValue(FILE_FIELDS).map((f) => f.trim()).filter((f) => f !== ""),
        prefixTemplate: PREFIX_TEMPLATE.value().trim(),
        allowedPrefix: ALLOWED_PREFIX.value(),
        onUpdate: ON_UPDATE.value(),
        maxObjectsPerDocument: MAX_OBJECTS_PER_DOCUMENT.value(),
    };
}
