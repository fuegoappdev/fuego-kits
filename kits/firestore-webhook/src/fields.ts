// Firestore field paths: `address.city`, with backticks around a segment that
// is not a plain identifier (`` `a.b`.c ``), as Firestore writes them.
import { toPlainJSON } from "../../_common/src/firestore-json.js";

const PLAIN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Joins segments into a field path, quoting the segments that need it. */
export function formatFieldPath(segments: string[]): string {
    return segments
        .map((s) => (PLAIN.test(s) ? s : "`" + s.replace(/[`\\]/g, (c) => "\\" + c) + "`"))
        .join(".");
}

/** Splits a field path into segments. Throws on an empty segment or an unclosed quote. */
export function parseFieldPath(path: string): string[] {
    const text = path.trim();
    const segments: string[] = [];
    let i = 0;
    for (;;) {
        let seg = "";
        if (text[i] === "`") {
            i++;
            let closed = false;
            while (i < text.length) {
                const c = text[i] as string;
                if (c === "\\" && i + 1 < text.length) {
                    seg += text[i + 1];
                    i += 2;
                } else if (c === "`") {
                    i++;
                    closed = true;
                    break;
                } else {
                    seg += c;
                    i++;
                }
            }
            if (!closed) {
                throw new Error(`unclosed backtick in field path ${JSON.stringify(path)}`);
            }
        } else {
            while (i < text.length && text[i] !== ".") {
                seg += text[i];
                i++;
            }
        }
        if (seg === "") {
            throw new Error(`empty segment in field path ${JSON.stringify(path)}`);
        }
        segments.push(seg);
        if (i === text.length) {
            return segments;
        }
        if (text[i] !== ".") {
            throw new Error(`expected "." after a quoted segment in ${JSON.stringify(path)}`);
        }
        i++;
        if (i === text.length) {
            throw new Error(`empty segment in field path ${JSON.stringify(path)}`);
        }
    }
}

/** True when one path is the other or lies inside it. */
export function overlaps(a: string[], b: string[]): boolean {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) {
        if (a[i] !== b[i]) {
            return false;
        }
    }
    return true;
}

type Data = Record<string, unknown>;

function isMap(v: unknown): v is Data {
    if (v === null || typeof v !== "object") {
        return false;
    }
    const proto = Object.getPrototypeOf(v);
    return proto === Object.prototype || proto === null;
}

function same(a: unknown, b: unknown): boolean {
    return JSON.stringify(toPlainJSON(a)) === JSON.stringify(toPlainJSON(b));
}

function diff(before: Data, after: Data, prefix: string[], out: string[][]): void {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const key of keys) {
        const inB = Object.hasOwn(before, key);
        const inA = Object.hasOwn(after, key);
        const b = before[key];
        const a = after[key];
        const path = [...prefix, key];
        if (inB && inA && isMap(b) && isMap(a)) {
            diff(b, a, path, out);
        } else if (inB !== inA || !same(b, a)) {
            out.push(path);
        }
    }
}

/**
 * The fields a change touched, as sorted field paths: every top-level field of
 * a created or deleted document; for an update, the deepest paths whose value
 * differs (a map compared member by member, any other value as a whole).
 */
export function changedFields(before: Data | undefined, after: Data | undefined): string[] {
    const out: string[][] = [];
    if (before && after) {
        diff(before, after, [], out);
    } else {
        for (const key of Object.keys(before ?? after ?? {})) {
            out.push([key]);
        }
    }
    return out.map(formatFieldPath).sort();
}
