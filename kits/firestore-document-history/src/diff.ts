// Which fields a write changed. Values are compared by what they hold, with
// their Firestore type: a Timestamp never equals its ISO string, NaN equals NaN,
// map key order does not count. Duck-typed, so tests need no firebase-admin.

type Data = Record<string, unknown>;

const PLAIN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Joins segments into a Firestore field path, quoting the segments that need it. */
export function formatFieldPath(segments: string[]): string {
    return segments.map((s) => (PLAIN.test(s) ? s : "`" + s.replace(/[`\\]/g, (c) => "\\" + c) + "`")).join(".");
}

export function isMap(v: unknown): v is Data {
    if (v === null || typeof v !== "object") {
        return false;
    }
    const proto = Object.getPrototypeOf(v);
    return (proto === Object.prototype || proto === null) && (canonical(v) as unknown[])[0] === "map";
}

/** A canonical, type-tagged form of a Firestore value, for comparisons. */
function canonical(v: unknown): unknown {
    if (v === null || v === undefined) return ["null"];
    switch (typeof v) {
        case "boolean":
            return ["bool", v];
        case "string":
            return ["str", v];
        case "number":
            return ["num", Number.isNaN(v) ? "NaN" : Object.is(v, -0) ? 0 : Number.isFinite(v) ? v : String(v)];
        case "bigint":
            return ["num", v.toString()];
        case "object":
            break;
        default:
            return ["other", String(v)];
    }
    const o = v as Record<string, unknown> & { toDate?: unknown; toArray?: () => number[]; toBase64?: () => string };
    if (Array.isArray(o)) return ["arr", o.map(canonical)];
    if (o instanceof Uint8Array) return ["bytes", Buffer.from(o).toString("base64")];
    if (typeof o.seconds === "number" && typeof o.nanoseconds === "number" && typeof o.toDate === "function") {
        return ["ts", o.seconds, o.nanoseconds];
    }
    if (typeof o.path === "string" && o.firestore !== undefined && typeof o.collection === "function") return ["ref", o.path];
    if (typeof o.latitude === "number" && typeof o.longitude === "number") return ["geo", o.latitude, o.longitude];
    if (typeof o.toArray === "function") return ["vec", o.toArray()];
    if (typeof o.toBase64 === "function") return ["bytes", o.toBase64()];
    if (o instanceof Date) return ["ts", Math.floor(o.getTime() / 1000), (o.getTime() % 1000) * 1e6];
    const keys = Object.keys(o).sort();
    return ["map", keys.map((k) => [k, canonical(o[k])])];
}

/** True when two Firestore values hold the same thing. */
export function sameValue(a: unknown, b: unknown): boolean {
    return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

function diff(before: Data, after: Data, prefix: string[], out: string[][]): void {
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
        const inB = Object.hasOwn(before, key);
        const inA = Object.hasOwn(after, key);
        const b = before[key];
        const a = after[key];
        const path = [...prefix, key];
        if (inB && inA && isMap(b) && isMap(a)) {
            diff(b, a, path, out);
        } else if (inB !== inA || !sameValue(b, a)) {
            out.push(path);
        }
    }
}

/** The changed fields as segment lists (see changedFields). */
export function changedPaths(before: Data | undefined, after: Data | undefined): string[][] {
    const out: string[][] = [];
    if (before && after) {
        diff(before, after, [], out);
    } else {
        for (const key of Object.keys(before ?? after ?? {})) out.push([key]);
    }
    return out.sort((x, y) => (formatFieldPath(x) < formatFieldPath(y) ? -1 : formatFieldPath(x) > formatFieldPath(y) ? 1 : 0));
}

/**
 * The fields a write touched, as sorted field paths: every top-level field of
 * a created or deleted document; for an update, the deepest paths whose value
 * differs (maps member by member, arrays and every other value as a whole).
 */
export function changedFields(before: Data | undefined, after: Data | undefined): string[] {
    return changedPaths(before, after).map(formatFieldPath);
}
