// Port rule 7: the extension's params (tests/fixtures/extension.yaml, a copy
// of firestore-shorten-urls-bitly 0.2.7's) against the kit's deploy manifest.
// Every difference would be a setting Fuego's migration assistant cannot
// carry over from an installed extension.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { compareParams, type KitParam, readExtensionParams } from "../../_common/src/extension-params.js";

const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");

it("declares the extension's params, carried over unchanged", () => {
    const extension = readExtensionParams(read("./fixtures/extension.yaml"));
    const kit = (JSON.parse(read("./manifest.snapshot.json")) as { params: KitParam[] }).params;
    expect(extension.map((p) => p.param)).toEqual(["BITLY_ACCESS_TOKEN", "COLLECTION_PATH", "URL_FIELD_NAME", "SHORT_URL_FIELD_NAME", "DATABASE", "DATABASE_REGION"]);
    expect(compareParams(extension, kit)).toEqual([]);
});

it("keeps the extension's function name and trigger", () => {
    const { functions } = JSON.parse(read("./manifest.snapshot.json")) as { functions: Array<{ name: string; eventType: string; resource: string }> };
    expect(functions).toEqual([
        {
            name: "fsurlshortener",
            trigger: "firestore",
            eventType: "google.cloud.firestore.document.v1.written",
            resource: "{{ params.COLLECTION_PATH }}/{documentId}",
        },
    ]);
});
