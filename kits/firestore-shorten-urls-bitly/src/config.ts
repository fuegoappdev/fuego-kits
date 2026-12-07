/*
 * Copyright 2019 Google LLC
 * Modified by Fuego, 2026: the params of extension.yaml as firebase-functions
 * params, read inside the handler instead of at module load.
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

// The params of the extension's extension.yaml (0.2.7): same names, labels,
// descriptions, defaults and validation, in the shape the official
// @firebase-function-kits packages use. tests/migration.test.ts checks them
// against a copy of extension.yaml. Values are read in configFromParams(),
// inside the handler, never at module load.
import { defineSecret, defineString, select } from "firebase-functions/params";

export const BITLY_ACCESS_TOKEN = defineSecret("BITLY_ACCESS_TOKEN", {
    label: "Bitly access token",
    description: "What is your Bitly access token? Generate this access token using [Bitly](https://bitly.com/a/oauth_apps).",
});

export const COLLECTION_PATH = defineString("COLLECTION_PATH", {
    label: "Collection path",
    description: "What is the path to the collection that contains the URLs that you want to shorten?",
    default: "urls",
    input: {
        text: {
            example: "urls",
            validationRegex: /^[^\/]+(\/[^\/]+\/[^\/]+)*$/,
            validationErrorMessage: "Must be a valid Cloud Firestore collection",
        },
    },
});

export const URL_FIELD_NAME = defineString("URL_FIELD_NAME", {
    label: "URL field name",
    description: "What is the name of the field that contains the original long URLs that you want to shorten?",
    default: "url",
    input: { text: { example: "url" } },
});

export const SHORT_URL_FIELD_NAME = defineString("SHORT_URL_FIELD_NAME", {
    label: "Short URL field name",
    description: "What is the name of the field where you want to store your shortened URLs?",
    default: "shortUrl",
    input: { text: { example: "shortUrl" } },
});

export const DATABASE = defineString("DATABASE", {
    label: "Firestore Instance ID",
    description:
        'The Firestore database to use. Use "(default)" for the default database. You can view your available Firestore databases at [https://console.cloud.google.com/firestore/databases](https://console.cloud.google.com/firestore/databases).',
    default: "(default)",
    input: { text: { example: "(default)" } },
});

// No default, as in the extension since 0.2.2. The value also places the
// function: see regionOption() in src/index.ts.
export const DATABASE_REGION = defineString("DATABASE_REGION", {
    label: "Firestore Instance Location",
    description:
        "Where is the Firestore database located? You can check your current database location at [https://console.cloud.google.com/firestore/databases](https://console.cloud.google.com/firestore/databases). The function in this kit deploys to the Cloud Run region closest to this location.",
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

/** The extension's config object, same keys. */
export interface Config {
    bitlyAccessToken: string;
    collectionPath: string;
    location: string | undefined;
    shortUrlFieldName: string;
    urlFieldName: string;
    database: string;
    databaseRegion: string;
}

/**
 * The configuration of the running instance. Call it inside a handler. The
 * extension logged LOCATION, which the Extensions platform set; a kit has no
 * such variable, so the function's own region stands in for it.
 */
export function configFromParams(env: NodeJS.ProcessEnv = process.env): Config {
    return {
        bitlyAccessToken: BITLY_ACCESS_TOKEN.value(),
        collectionPath: COLLECTION_PATH.value(),
        location: env.LOCATION ?? env.FUNCTION_REGION,
        shortUrlFieldName: SHORT_URL_FIELD_NAME.value(),
        urlFieldName: URL_FIELD_NAME.value(),
        database: DATABASE.value(),
        databaseRegion: DATABASE_REGION.value(),
    };
}
