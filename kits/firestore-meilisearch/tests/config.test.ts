// configFromParams: the values of the params, read inside the handler, and the
// extension's fallbacks (LOCATION, an unset API key read as '').
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { configFromParams } from "../src/config.js";

const keys = ["COLLECTION_PATH", "MEILISEARCH_HOST", "MEILISEARCH_INDEX_NAME", "MEILISEARCH_FIELDS_TO_INDEX", "MEILISEARCH_API_KEY"];
let saved: Record<string, string | undefined>;

beforeEach(() => {
    saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    Object.assign(process.env, {
        COLLECTION_PATH: "movies",
        MEILISEARCH_HOST: "http://127.0.0.1:7700",
        MEILISEARCH_INDEX_NAME: "movies_index",
        MEILISEARCH_FIELDS_TO_INDEX: "title,year",
    });
    delete process.env.MEILISEARCH_API_KEY;
});
afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
});

describe("configFromParams", () => {
    it("reads the params, an unset API key as ''", () => {
        expect(configFromParams({})).toStrictEqual({
            location: "europe-west1",
            collectionPath: "movies",
            meilisearch: { host: "http://127.0.0.1:7700", apiKey: "", indexUid: "movies_index", fieldsToIndex: "title,year" },
        });
    });
    it("passes a set API key through", () => {
        process.env.MEILISEARCH_API_KEY = "key";
        expect(configFromParams({}).meilisearch.apiKey).toBe("key");
    });
    it("location: LOCATION, then FUNCTION_REGION, then the extension's europe-west1", () => {
        expect(configFromParams({ LOCATION: "us-east1", FUNCTION_REGION: "asia-east1" }).location).toBe("us-east1");
        expect(configFromParams({ FUNCTION_REGION: "asia-east1" }).location).toBe("asia-east1");
        expect(configFromParams({}).location).toBe("europe-west1");
    });
});
