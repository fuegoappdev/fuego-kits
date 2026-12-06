// One history entry for one write: where it goes and what it holds.
import type { Config } from "./config.js";
import { changedPaths, formatFieldPath, isMap } from "./diff.js";

type Data = Record<string, unknown>;

export interface SnapshotLike {
    exists: boolean;
    data(): Data | undefined;
}

/** What buildEntry needs from an onDocumentWrittenWithAuthContext event. */
export interface WrittenEvent {
    id: string;
    time: string;
    /** The document's path relative to the database, `users/u1`. */
    document: string;
    authType?: string;
    authId?: string;
    data?: { before?: SnapshotLike; after?: SnapshotLike };
}

export interface Entry {
    /** The history document's path. */
    path: string;
    data: Data;
}

/** Entries bigger than this lose `before`, then `after` (Firestore's limit is 1 MiB). */
export const MAX_ENTRY_BYTES = 900 * 1024;

function stringSize(s: string): number {
    return Buffer.byteLength(s, "utf8") + 1;
}

/** The storage size of a value, as Firestore documents it ("Storage size calculations"). */
export function valueSize(v: unknown): number {
    if (v === null || v === undefined || typeof v === "boolean") return 1;
    if (typeof v === "number" || typeof v === "bigint") return 8;
    if (typeof v === "string") return stringSize(v);
    if (v instanceof Date) return 8;
    if (v instanceof Uint8Array) return v.byteLength;
    if (Array.isArray(v)) return v.reduce((n: number, x) => n + valueSize(x), 0);
    const o = v as Record<string, unknown> & { toDate?: unknown; toArray?: () => number[]; toBase64?: () => string };
    if (typeof o.seconds === "number" && typeof o.nanoseconds === "number" && typeof o.toDate === "function") return 8;
    if (typeof o.path === "string" && o.firestore !== undefined) return documentNameSize(o.path);
    if (typeof o.latitude === "number" && typeof o.longitude === "number") return 16;
    if (typeof o.toArray === "function") return o.toArray().length * 8;
    if (typeof o.toBase64 === "function") return Math.ceil((o.toBase64().length * 3) / 4);
    return Object.entries(o).reduce((n, [k, x]) => n + stringSize(k) + valueSize(x), 0);
}

function documentNameSize(path: string): number {
    return path.split("/").reduce((n, s) => n + stringSize(s), 0) + 16;
}

/** The storage size of a document: its name, its fields and 32 more bytes. */
export function documentSize(path: string, data: Data): number {
    return documentNameSize(path) + valueSize(data) + 32;
}

function snapshotData(s: SnapshotLike | undefined): Data | undefined {
    return s?.exists ? (s.data() ?? {}) : undefined;
}

function startsWith(path: string[], prefix: string[]): boolean {
    return prefix.length <= path.length && prefix.every((s, i) => path[i] === s);
}

function valueAt(data: Data, path: string[]): unknown {
    let v: unknown = data;
    for (const s of path) v = isMap(v) ? v[s] : undefined;
    return v;
}

function setAt(data: Data, path: string[], value: unknown): void {
    let m = data;
    for (const s of path.slice(0, -1)) {
        if (!isMap(m[s])) m[s] = {};
        m = m[s] as Data;
    }
    m[path[path.length - 1] as string] = value;
}

/**
 * The history entry of a write, or null when nothing is recorded: a path
 * inside the history, a write that changed nothing, or an update that touched
 * only IGNORE_FIELDS.
 */
export function buildEntry(event: WrittenEvent, config: Config): Entry | null {
    const segments = event.document.split("/");
    // Every other segment is a collection id: a document inside the history is never recorded.
    if (segments.some((s, i) => i % 2 === 0 && s === config.historyName)) return null;
    const before = snapshotData(event.data?.before);
    const after = snapshotData(event.data?.after);
    if (!before && !after) return null;
    const type = !before ? "created" : !after ? "deleted" : "updated";

    // Ignored fields only decide whether an update is recorded: once it is,
    // the entry lists and stores them like any other field.
    const changed = changedPaths(before, after);
    if (type === "updated" && !changed.some((p) => !config.ignoreFields.some((ig) => startsWith(p, ig)))) return null;

    const at = new Date(event.time);
    const actor: Data = { type: event.authType || "unknown" };
    if (event.authId) actor.id = event.authId;
    const data: Data = { path: event.document, type, at, eventId: event.id, actor, changedFields: changed.map(formatFieldPath) };

    let path: string;
    if (config.historyLocation === "collection") {
        path = `${config.historyName}/${event.id}`;
        data.collection = segments.slice(0, -1).join("/");
        data.documentId = segments[segments.length - 1];
    } else {
        path = `${event.document}/${config.historyName}/${event.id}`;
    }
    if (config.retentionDays > 0) data.expireAt = new Date(at.getTime() + config.retentionDays * 86_400_000);

    if (config.store === "changed-fields") {
        const changes: Data = {};
        const removed: string[] = [];
        for (const p of changed) {
            const v = after ? valueAt(after, p) : undefined;
            if (v === undefined) removed.push(formatFieldPath(p));
            else setAt(changes, p, v);
        }
        if (Object.keys(changes).length > 0) data.changes = changes;
        if (removed.length > 0) data.removedFields = removed;
    } else {
        if (config.store === "before-and-after" && before) data.before = before;
        if (after) data.after = after;
    }

    for (const field of ["before", "after", "changes"]) {
        if (documentSize(path, data) <= MAX_ENTRY_BYTES) break;
        if (field in data) {
            delete data[field];
            data.truncated = true;
        }
    }
    return { path, data };
}
