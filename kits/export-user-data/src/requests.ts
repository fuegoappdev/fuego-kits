// Who may start an export, and when.
import { createHash } from "node:crypto";

export type ExportStatus = "pending" | "running" | "done" | "error" | "expired";

/** The status document of an export. Times are milliseconds since the epoch here; Firestore stores Timestamps. */
export interface ExportDoc {
    uid: string;
    status: ExportStatus;
    requestedBy: "user" | "admin";
    createdAt: number;
    startedAt?: number;
    finishedAt?: number;
    /** The output bucket and where the export lives in it: a folder ending in `/` or a `.zip` object. */
    bucket?: string;
    storagePath?: string;
    files?: number;
    bytes?: number;
    expiresAt?: number;
    /** A short code, never data. */
    error?: string;
    attempt?: number;
}

/** A `running` export older than this is taken over; a `pending` one no longer blocks its user. */
export const STALE_MS = 40 * 60_000;

export type RequestDecision =
    | { ok: true }
    | { ok: false; code: "already-exists"; exportId: string }
    | { ok: false; code: "resource-exhausted"; retryAfterSeconds: number };

/** Whether a user, whose exports are `exports`, may start another one now. */
export function canRequest(exports: Array<ExportDoc & { id: string }>, now: number, minIntervalHours: number): RequestDecision {
    for (const e of exports) {
        const since = Math.max(e.createdAt, e.startedAt ?? 0);
        if ((e.status === "pending" || e.status === "running") && now - since < STALE_MS) {
            return { ok: false, code: "already-exists", exportId: e.id };
        }
    }
    const last = Math.max(0, ...exports.map((e) => e.createdAt));
    const wait = last + minIntervalHours * 3600_000 - now;
    if (exports.length > 0 && wait > 0) {
        return { ok: false, code: "resource-exhausted", retryAfterSeconds: Math.ceil(wait / 1000) };
    }
    return { ok: true };
}

export function newExportDoc(uid: string, requestedBy: "user" | "admin", now: number): ExportDoc {
    return { uid, status: "pending", requestedBy, createdAt: now };
}

/** The Cloud Tasks id of an export's task: a second enqueue of the same export is refused. */
export function taskId(exportId: string): string {
    return `export-${createHash("sha256").update(exportId).digest("hex").slice(0, 40)}`;
}
