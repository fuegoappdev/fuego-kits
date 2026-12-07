// The folder of a deleted document (PREFIX_TEMPLATE) and the folder the kit
// may delete in (ALLOWED_PREFIX). Pure functions.
import { fillTemplate, parseTemplate, templateParams } from "../../_common/src/paths.js";
import { isSafeObjectPath } from "./refs.js";

/** The wildcard every prefix template must hold: the deleted document's own id. */
export const DOCUMENT_ID = "documentId";

function problemOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * Why a PREFIX_TEMPLATE cannot be used with the trigger path `trigger`
 * (`<COLLECTION_PATH>/{documentId}`), or null. A template is a folder: it ends
 * with `/`, uses only wildcards of the trigger path, and holds `{documentId}`,
 * so the folder belongs to one document and never to its parent (a template
 * of `users/{uid}/` would delete a user's files with each of their orders).
 */
export function checkPrefixTemplate(template: string, trigger: string): string | null {
    if (template.startsWith("/")) return "PREFIX_TEMPLATE must not start with `/`.";
    if (!template.endsWith("/")) return "PREFIX_TEMPLATE must end with `/` (it names a folder).";
    const body = template.slice(0, -1);
    let segments;
    try {
        segments = parseTemplate(body);
    } catch (error) {
        return `PREFIX_TEMPLATE: ${problemOf(error)}.`;
    }
    for (const segment of segments) {
        if ("literal" in segment && (segment.literal === "." || segment.literal === "..")) {
            return "PREFIX_TEMPLATE must not hold a `.` or `..` segment.";
        }
    }
    const names = templateParams(body);
    if (names.length === 0) return "PREFIX_TEMPLATE must hold a wildcard, at least `{documentId}`.";
    let triggerNames: string[];
    try {
        triggerNames = templateParams(trigger);
    } catch (error) {
        return `COLLECTION_PATH: ${problemOf(error)}.`;
    }
    for (const name of names) {
        if (!triggerNames.includes(name)) return `PREFIX_TEMPLATE uses {${name}}, which the collection path does not have.`;
    }
    if (!names.includes(DOCUMENT_ID)) return "PREFIX_TEMPLATE must hold `{documentId}`, so the folder belongs to the deleted document only.";
    return null;
}

/** The folder of one event, or why this event gets none. */
export function resolvePrefix(template: string, params: Record<string, string | undefined>): { prefix: string } | { refused: string } {
    if (!template.endsWith("/") || template.startsWith("/")) return { refused: "the template is not a folder" };
    for (const [name, value] of Object.entries(params)) {
        if (value === "." || value === "..") return { refused: `the value of {${name}} is \`${value}\`` };
    }
    let filled: string;
    try {
        filled = fillTemplate(template.slice(0, -1), params);
    } catch (error) {
        return { refused: problemOf(error) };
    }
    if (!isSafeObjectPath(filled)) return { refused: "the folder is not a safe path" };
    return { prefix: `${filled}/` };
}

/**
 * ALLOWED_PREFIX as a folder: trimmed, without a leading `/`, ending with `/`;
 * empty for the whole bucket. Throws on an unsafe value.
 */
export function normalizeAllowedPrefix(value: string): string {
    let text = value.trim();
    if (text === "") return "";
    if (text.startsWith("/")) text = text.slice(1);
    if (text.endsWith("/")) text = text.slice(0, -1);
    if (!isSafeObjectPath(text)) throw new Error(`ALLOWED_PREFIX ${JSON.stringify(value)} is not a folder path.`);
    return `${text}/`;
}

/** True when the kit may delete `path`: inside the folder `allowed` (or anywhere when it is empty). */
export function isAllowed(path: string, allowed: string): boolean {
    return allowed === "" || path.startsWith(allowed);
}
