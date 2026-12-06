import { describe, expect, it } from "vitest";
import { compareParams, type KitParam, readExtensionParams } from "../src/extension-params.js";

const YAML = `
name: some-extension
params:
  - param: TOKEN
    label: API token
    type: secret
    description: >
      Your token.
    example: abc
    required: true
  - param: COLLECTION_PATH
    label: Collection path
    description: >
      What is the path to the collection?
    example: items
    validationRegex: "^[^/]+(/[^/]+/[^/]+)*$"
    validationErrorMessage: Must be a valid Cloud Firestore collection
    default: items
    required: true
  - param: TTL
    label: TTL
    description: How long.
    default: 1
    required: true
  - param: OPTIONAL_FIELD
    label: Optional field
    description: Can be left blank.
  - param: NEEDED
    label: Needed
    description: Must be given.
    required: true
  - param: REGION
    label: Region
    description: Where.
    type: select
    options:
      - label: Iowa
        value: us-central1
      - value: europe-west1
    required: true
    immutable: true
`;

const KIT: KitParam[] = [
    { name: "TOKEN", type: "secret", label: "API token", description: "Your token." },
    {
        name: "COLLECTION_PATH",
        type: "string",
        label: "Collection path",
        description: "What is the path to the collection? Wildcards are allowed.",
        default: "items",
        input: { text: { example: "items", validationRegex: "^[^\\/]+(\\/[^\\/]+\\/[^\\/]+)*$", validationErrorMessage: "Must be a valid Cloud Firestore collection" } },
    },
    { name: "TTL", type: "string", label: "TTL", description: "How long.", default: "1" },
    { name: "OPTIONAL_FIELD", type: "string", label: "Optional field", description: "Can be left blank.", default: "" },
    { name: "NEEDED", type: "string", label: "Needed", description: "Must be given." },
    {
        name: "REGION",
        type: "string",
        label: "Region",
        description: "Where.",
        input: { select: { options: [{ label: "Iowa", value: "us-central1" }, { value: "europe-west1" }] } },
    },
];

const clone = (): KitParam[] => JSON.parse(JSON.stringify(KIT));

describe("compareParams", () => {
    const ext = readExtensionParams(YAML);

    it("accepts a faithful port (description extended, regex escaped differently, numeric default as text)", () => {
        expect(compareParams(ext, KIT)).toEqual([]);
    });

    it("reports a missing, a renamed and an added param", () => {
        const kit = clone().filter((p) => p.name !== "TTL");
        kit.find((p) => p.name === "NEEDED")!.name = "REQUIRED_VALUE";
        expect(compareParams(ext, kit)).toEqual([
            "TTL: in extension.yaml but not declared by the kit",
            "NEEDED: in extension.yaml but not declared by the kit",
            "REQUIRED_VALUE: declared by the kit but not in extension.yaml",
        ]);
        expect(compareParams(ext, kit, { notPorted: { TTL: "why", NEEDED: "why" }, added: { REQUIRED_VALUE: "why" } })).toEqual([]);
    });

    it("reports a changed default, a default on a required param and a missing empty default", () => {
        const kit = clone();
        kit.find((p) => p.name === "COLLECTION_PATH")!.default = "other";
        kit.find((p) => p.name === "NEEDED")!.default = "x";
        delete kit.find((p) => p.name === "OPTIONAL_FIELD")!.default;
        expect(compareParams(ext, kit)).toEqual([
            'COLLECTION_PATH: default "other", extension "items"',
            "OPTIONAL_FIELD: optional without a default in the extension, so the kit's default must be empty (has undefined)",
            'NEEDED: required without a default in the extension, but the kit has default "x"',
        ]);
    });

    it("reports a changed type, label, description, example, regex, message and options", () => {
        const kit = clone();
        kit.find((p) => p.name === "TOKEN")!.type = "string";
        const path = kit.find((p) => p.name === "COLLECTION_PATH")!;
        path.label = "Path";
        path.description = "Another text.";
        path.input!.text = { example: "x", validationRegex: "^.+$", validationErrorMessage: "Bad" };
        kit.find((p) => p.name === "REGION")!.input!.select!.options.reverse();
        expect(compareParams(ext, kit)).toEqual([
            "TOKEN: type string, expected secret (extension type secret)",
            'COLLECTION_PATH: label "Path", extension "Collection path"',
            "COLLECTION_PATH: description does not start with the extension's",
            'COLLECTION_PATH: example "x", extension "items"',
            "COLLECTION_PATH: validation regex /^.+$/, extension /^[^/]+(/[^/]+/[^/]+)*$/",
            "COLLECTION_PATH: validation error message differs",
            "REGION: select options differ (values, labels or order)",
        ]);
    });
});
