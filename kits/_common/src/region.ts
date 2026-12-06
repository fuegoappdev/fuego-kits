/*
 * Copyright 2019 Google LLC
 * Copyright 2026 Fuego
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
 *
 * Adapted from src/region.ts of @firebase-function-kits/firestore-bigquery-export
 * 0.1.3, so a Fuego kit places its Firestore functions the way the official kits do.
 */

// Firestore multi-region locations are not Cloud Run regions; deploying a
// function to one fails, so they map to a region inside the multi-region.
const MULTI_REGION_TO_FUNCTION_REGION: Record<string, string> = {
    nam5: "us-central1",
    nam7: "us-central1",
    eur3: "europe-west1",
};

/**
 * Maps a Firestore database location to the region the functions deploy to.
 * Case and surrounding spaces are ignored; a regional location passes through
 * in lower case; an unset or blank location gives `undefined` (no region
 * declared: the CLI uses its default).
 */
export function firestoreLocationToFunctionRegion(location: string | undefined): string | undefined {
    const normalized = location?.trim().toLowerCase();
    if (!normalized) {
        return undefined;
    }
    return MULTI_REGION_TO_FUNCTION_REGION[normalized] ?? normalized;
}

/**
 * The `region` option of a Firestore kit's functions, from the
 * `DATABASE_REGION` variable of the instance's `.env`.
 *
 * This is the one documented exception to "nothing from process.env at load":
 * a region is not a param expression the CLI can resolve, so, like the
 * official kits, it is read when the module loads. The catalog loads kits with
 * an empty environment, so the catalog and the discovery snapshot never show
 * a region. Whoever installs the kit (Fuego, or the user by hand) writes
 * `DATABASE_REGION` into the instance's `.env`.
 */
export function regionOption(env: NodeJS.ProcessEnv = process.env): { region: string } | Record<string, never> {
    const region = firestoreLocationToFunctionRegion(env.DATABASE_REGION);
    return region ? { region } : {};
}
