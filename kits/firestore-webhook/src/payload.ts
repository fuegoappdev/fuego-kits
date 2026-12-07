// The change a function receives, reduced to plain data, and the JSON body of
// the `json` format.
import { type PlainJSON, toPlainJSON } from "../../_common/src/firestore-json.js";
import { changedFields } from "./fields.js";

export type ChangeType = "created" | "updated" | "deleted";
export const CHANGE_TYPES: readonly ChangeType[] = ["created", "updated", "deleted"];

/** One document change: the event's attributes and the raw document data. */
export interface Change {
    id: string;
    time: string;
    project: string;
    database: string;
    document: string;
    params: Record<string, string>;
    /** The document before the change; undefined when it did not exist. */
    before: Record<string, unknown> | undefined;
    /** The document after the change; undefined when it was deleted. */
    after: Record<string, unknown> | undefined;
}

/** Largest JSON body sent with the documents in it (256 KiB). */
export const MAX_BODY_BYTES = 256 * 1024;

export function changeTypeOf(before: unknown, after: unknown): ChangeType | null {
    if (before === undefined) {
        return after === undefined ? null : "created";
    }
    return after === undefined ? "deleted" : "updated";
}

export interface JsonOptions {
    includeBefore: boolean;
}

/**
 * The `json` body: `{id, type, time, project, database, document, params,
 * after, before?, changedFields}`; `before` only with INCLUDE_BEFORE and
 * never for a created document. Over MAX_BODY_BYTES, `after` and `before`
 * become null and `truncated: true` is added: the receiver reads the document
 * itself.
 */
export function buildJsonBody(change: Change, options: JsonOptions, fields = changedFields(change.before, change.after)): string {
    const type = changeTypeOf(change.before, change.after);
    const body: Record<string, PlainJSON> = {
        id: change.id,
        type,
        time: change.time,
        project: change.project,
        database: change.database,
        document: change.document,
        params: change.params,
        after: change.after === undefined ? null : toPlainJSON(change.after),
    };
    const withBefore = options.includeBefore && change.before !== undefined;
    if (withBefore) {
        body.before = toPlainJSON(change.before);
    }
    body.changedFields = fields;
    const text = JSON.stringify(body);
    if (Buffer.byteLength(text) <= MAX_BODY_BYTES) {
        return text;
    }
    body.after = null;
    if (withBefore) {
        body.before = null;
    }
    body.truncated = true;
    return JSON.stringify(body);
}
