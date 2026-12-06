// Port rule 7: the extension's params (tests/fixtures/extension.yaml, a copy
// of firestore-meilisearch 0.4.0's) against the kit's deploy manifest. Every
// difference would be a setting Fuego's migration assistant cannot carry over
// from an installed extension.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { compareParams, type KitParam, readExtensionParams } from "../../_common/src/extension-params.js";

const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");

it("declares the extension's params, carried over unchanged", () => {
    const extension = readExtensionParams(read("./fixtures/extension.yaml"));
    const kit = (JSON.parse(read("./manifest.snapshot.json")) as { params: KitParam[] }).params;
    expect(extension.map((p) => p.param)).toEqual([
        "LOCATION",
        "COLLECTION_PATH",
        "MEILISEARCH_FIELDS_TO_INDEX",
        "MEILISEARCH_INDEX_NAME",
        "MEILISEARCH_HOST",
        "MEILISEARCH_API_KEY",
    ]);
    expect(
        compareParams(extension, kit, {
            notPorted: { LOCATION: "the extension's function location: Fuego's migration makes it the function's default region" },
        }),
    ).toEqual([]);
});

it("keeps the extension's function name and trigger", () => {
    const { functions } = JSON.parse(read("./manifest.snapshot.json")) as { functions: unknown[] };
    expect(functions).toEqual([
        {
            name: "indexingWorker",
            trigger: "firestore",
            eventType: "google.cloud.firestore.document.v1.written",
            resource: "{{ params.COLLECTION_PATH }}/{documentId}",
        },
    ]);
});
