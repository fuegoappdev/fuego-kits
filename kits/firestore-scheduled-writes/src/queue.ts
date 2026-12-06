// The queue document format and the target check, as pure functions.

export const OPS = ["set", "merge", "update", "create", "delete"] as const;
export type Op = (typeof OPS)[number];

/** Short codes stored in a queue document's `error` field. */
export type ProblemCode =
    | "bad-deliver-time"
    | "bad-invalid-after-time"
    | "bad-target"
    | "bad-op"
    | "missing-data"
    | "bad-data"
    | "target-not-allowed"
    | "not-found"
    | "already-exists"
    | "invalid-write";

export interface QueuedWrite {
    /** The target document's path, without leading or trailing slashes. */
    path: string;
    op: Op;
    /** Absent for `delete`. */
    data?: Record<string, unknown>;
    deliverTime: number;
    invalidAfterTime?: number;
}

export type Parsed = { ok: true; write: QueuedWrite } | { ok: false; code: ProblemCode };

type TimestampLike = { toMillis(): number };

function millisOf(v: unknown): number | undefined {
    if (v && typeof v === "object" && typeof (v as TimestampLike).toMillis === "function") return (v as TimestampLike).toMillis();
    return undefined;
}

function segmentsOf(path: string): string[] | undefined {
    const trimmed = path.replace(/^\/+|\/+$/g, "");
    if (trimmed === "") return undefined;
    const segments = trimmed.split("/");
    return segments.some((s) => s === "") ? undefined : segments;
}

/**
 * Reads a queue document. A `collection` target gets the queue document's id,
 * so a delivery that is repeated writes the same document again.
 */
export function parseQueueDoc(data: Record<string, unknown>, queueId: string): Parsed {
    const deliverTime = millisOf(data.deliverTime);
    if (deliverTime === undefined) return { ok: false, code: "bad-deliver-time" };
    let invalidAfterTime: number | undefined;
    if (data.invalidAfterTime !== undefined && data.invalidAfterTime !== null) {
        invalidAfterTime = millisOf(data.invalidAfterTime);
        if (invalidAfterTime === undefined) return { ok: false, code: "bad-invalid-after-time" };
    }

    const hasPath = data.path !== undefined;
    const hasCollection = data.collection !== undefined;
    if (hasPath === hasCollection) return { ok: false, code: "bad-target" };
    const raw = hasPath ? data.path : data.collection;
    if (typeof raw !== "string") return { ok: false, code: "bad-target" };
    const segments = segmentsOf(raw);
    if (!segments) return { ok: false, code: "bad-target" };
    if (hasPath ? segments.length % 2 !== 0 : segments.length % 2 !== 1) return { ok: false, code: "bad-target" };
    const path = hasPath ? segments.join("/") : [...segments, queueId].join("/");

    const op = data.op === undefined ? "set" : data.op;
    if (typeof op !== "string" || !(OPS as readonly string[]).includes(op)) return { ok: false, code: "bad-op" };

    if (op === "delete") return { ok: true, write: { path, op, deliverTime, invalidAfterTime } };
    if (data.data === undefined || data.data === null) return { ok: false, code: "missing-data" };
    if (typeof data.data !== "object" || Array.isArray(data.data)) return { ok: false, code: "bad-data" };
    return { ok: true, write: { path, op: op as Op, data: data.data as Record<string, unknown>, deliverTime, invalidAfterTime } };
}

/** ALLOWED_TARGET_PREFIXES as written: trimmed, without slashes at either end, empty entries dropped. */
export function cleanPrefixes(prefixes: string[]): string[] {
    return prefixes.map((p) => p.trim().replace(/^\/+|\/+$/g, "")).filter((p) => p !== "");
}

const RESERVED_PREFIX = "_fuego_kits_";

function startsWithSegments(path: string[], prefix: string[]): boolean {
    return prefix.length <= path.length && prefix.every((s, i) => s === path[i]);
}

/**
 * Whether the queue may write to `path`. Prefixes match whole segments
 * (`posts` allows `posts/a`, not `posts-private/a`); `*` allows everything.
 * The queue collection, what lies under its documents, and collections whose
 * name starts with `_fuego_kits_` are never allowed.
 */
export function targetAllowed(path: string, prefixes: string[], queueCollection: string): boolean {
    const segments = path.split("/");
    if (segments.some((s) => s.startsWith(RESERVED_PREFIX))) return false;
    const queue = segmentsOf(queueCollection);
    if (queue && startsWithSegments(segments, queue)) return false;
    return cleanPrefixes(prefixes).some((p) => p === "*" || startsWithSegments(segments, p.split("/")));
}
