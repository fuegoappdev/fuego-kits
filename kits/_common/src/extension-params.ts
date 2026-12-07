// The "migration" check of a kit ported from a Firebase Extension (port rule 7):
// the params of the extension's extension.yaml against the params of the kit's
// deploy manifest (tests/manifest.snapshot.json, which the discovery test pins
// to the packed kit).
//
// Fuego's migration assistant prefills a kit's settings from the extension's by
// param name, and Fuego's installer and the Firebase CLI accept a value by the
// kit's own rules: a param renamed, retyped, given another default or another
// validation is a setting the user types again, or a value the kit refuses.
//
// Test-only: no kit's src imports this file, so it is never bundled (and
// `yaml` stays a devDependency of the repository).
import { parse } from "yaml";

/** A param of extension.yaml, as written there. */
export interface ExtensionParam {
    param: string;
    label?: string;
    description?: string;
    type?: string;
    default?: unknown;
    example?: unknown;
    validationRegex?: string;
    validationErrorMessage?: string;
    required?: boolean;
    immutable?: boolean;
    options?: Array<{ label?: string; value: unknown }>;
}

/** A param of a kit's deploy manifest, as tests/manifest.snapshot.json holds it. */
export interface KitParam {
    name: string;
    type: string;
    label?: string;
    description?: string;
    default?: unknown;
    input?: {
        text?: { example?: string; validationRegex?: string; validationErrorMessage?: string };
        select?: { options: Array<{ label?: string; value: unknown }> };
        multiSelect?: { options: Array<{ label?: string; value: unknown }> };
        resource?: unknown;
    };
}

export interface CompareOptions {
    /** Extension params the kit does not declare, each with the reason. */
    notPorted?: Record<string, string>;
    /** Kit params the extension does not have, each with the reason. */
    added?: Record<string, string>;
}

/** The params of an extension.yaml. */
export function readExtensionParams(yamlText: string): ExtensionParam[] {
    const doc = parse(yamlText) as { params?: ExtensionParam[] };
    return doc.params ?? [];
}

const words = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
// `\/` and `/` match the same in a pattern; JSON and RegExp sources escape it
// differently.
const regexSource = (r: string) => new RegExp(r).source.replace(/\\\//g, "/");
const asText = (v: unknown) => (Array.isArray(v) ? v.map(String).join(",") : String(v));

/** The kit's param type and input kind an extension param type becomes. */
function expectedShape(type: string): { type: string; input?: "select" | "multiSelect" | "resource" } {
    switch (type) {
        case "secret":
            return { type: "secret" };
        case "select":
            return { type: "string", input: "select" };
        case "multiselect":
            return { type: "list", input: "multiSelect" };
        case "selectresource":
            return { type: "string", input: "resource" };
        default:
            return { type: "string" };
    }
}

/**
 * The differences between the extension's params and the kit's, one line each;
 * empty when a migration carries every value over unchanged. The rules, which
 * are what the official @firebase-function-kits ports do:
 *
 * - every extension param has a kit param of the same name (or is listed in
 *   `notPorted`), and every kit param is the extension's (or is in `added`);
 * - `string` stays a string, `select` a string with a select input,
 *   `multiselect` a list with a multi-select input, `secret` a secret;
 * - labels are equal; the kit's description starts with the extension's
 *   (whitespace folded), so a kit may add a sentence;
 * - a default is the same text; a required param without a default has no
 *   default in the kit (a value must be given), and a param that is not
 *   required and has no default defaults to the empty value;
 * - example, validation regex (compared as `RegExp` sources, with `\/` read
 *   as `/`) and its error message are the same;
 * - select options are the same values with the same labels, in order;
 * - `immutable` has no counterpart in a kit and is ignored.
 */
export function compareParams(extension: ExtensionParam[], kit: KitParam[], options: CompareOptions = {}): string[] {
    const problems: string[] = [];
    const kitByName = new Map(kit.map((p) => [p.name, p]));
    const extNames = new Set(extension.map((p) => p.param));

    for (const ext of extension) {
        const name = ext.param;
        const k = kitByName.get(name);
        if (!k) {
            if (!options.notPorted?.[name]) problems.push(`${name}: in extension.yaml but not declared by the kit`);
            continue;
        }
        if (options.notPorted?.[name]) problems.push(`${name}: listed as not ported but declared by the kit`);

        const shape = expectedShape((ext.type ?? "string").toLowerCase());
        if (k.type !== shape.type) problems.push(`${name}: type ${k.type}, expected ${shape.type} (extension type ${ext.type ?? "string"})`);
        if (shape.input && !k.input?.[shape.input]) problems.push(`${name}: expected a ${shape.input} input`);

        if (words(k.label) !== words(ext.label)) problems.push(`${name}: label ${JSON.stringify(k.label)}, extension ${JSON.stringify(ext.label)}`);
        if (!words(k.description).startsWith(words(ext.description))) {
            problems.push(`${name}: description does not start with the extension's`);
        }

        if (shape.type !== "secret") {
            const empty = shape.type === "list" ? [] : "";
            if (ext.default !== undefined) {
                if (k.default === undefined || asText(k.default) !== asText(ext.default)) {
                    problems.push(`${name}: default ${JSON.stringify(k.default)}, extension ${JSON.stringify(ext.default)}`);
                }
            } else if (ext.required) {
                if (k.default !== undefined) problems.push(`${name}: required without a default in the extension, but the kit has default ${JSON.stringify(k.default)}`);
            } else if (k.default === undefined || asText(k.default) !== asText(empty)) {
                problems.push(`${name}: optional without a default in the extension, so the kit's default must be empty (has ${JSON.stringify(k.default)})`);
            }
        }

        const text = k.input?.text;
        if (shape.type !== "secret" && !shape.input && ext.example !== undefined && text?.example !== String(ext.example)) {
            problems.push(`${name}: example ${JSON.stringify(text?.example)}, extension ${JSON.stringify(ext.example)}`);
        }
        if ((ext.validationRegex === undefined) !== (text?.validationRegex === undefined)) {
            problems.push(`${name}: validation regex ${text?.validationRegex === undefined ? "missing" : "added"}`);
        } else if (ext.validationRegex !== undefined && regexSource(ext.validationRegex) !== regexSource(text!.validationRegex!)) {
            problems.push(`${name}: validation regex /${text!.validationRegex}/, extension /${ext.validationRegex}/`);
        }
        if (ext.validationErrorMessage !== undefined && words(text?.validationErrorMessage) !== words(ext.validationErrorMessage)) {
            problems.push(`${name}: validation error message differs`);
        }

        if (shape.input === "select" || shape.input === "multiSelect") {
            const kitOptions = (k.input?.[shape.input]?.options ?? []).map((o) => `${o.label ?? String(o.value)}=${String(o.value)}`);
            const extOptions = (ext.options ?? []).map((o) => `${o.label ?? String(o.value)}=${String(o.value)}`);
            if (kitOptions.join("\n") !== extOptions.join("\n")) problems.push(`${name}: select options differ (values, labels or order)`);
        }
    }

    for (const k of kit) {
        if (!extNames.has(k.name) && !options.added?.[k.name]) problems.push(`${k.name}: declared by the kit but not in extension.yaml`);
    }
    return problems;
}
