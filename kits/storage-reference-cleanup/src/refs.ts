// What a document's fields point to in Cloud Storage. Pure functions.
//
// The accepted forms follow the Firebase Web SDK's own parser
// (`Location.makeFromUrl` in @firebase/storage 0.14): `gs://<bucket>/<path>`,
// a download URL `http(s)://firebasestorage.googleapis.com/v<n>/b/<bucket>/o/<encoded path>?…`
// (also on the Storage emulator, a loopback host), and
// `https://storage.googleapis.com/<bucket>/<path>` (or storage.cloud.google.com).
// Any other string without a scheme is a bare object path in the kit's bucket.

/** Why a reference was dropped; only `otherBucket` is worth a warning. */
export type Dropped = "otherBucket";

const LOOPBACK = "(?:127\\.0\\.0\\.1|localhost|\\[::1\\])(?::\\d+)?";
const BUCKET = "([A-Za-z0-9.\\-_]+)";
const GS = new RegExp(`^gs://${BUCKET}(?:/(.*))?$`, "i");
const DOWNLOAD = new RegExp(`^https?://(?:firebasestorage\\.googleapis\\.com|${LOOPBACK})/v[A-Za-z0-9_]+/b/${BUCKET}/o(?:/([^?#]*))?(?:[?#].*)?$`, "i");
const CLOUD = new RegExp(`^https?://(?:storage\\.googleapis\\.com|storage\\.cloud\\.google\\.com)/${BUCKET}/([^?#]*)(?:[?#].*)?$`, "i");
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;

/**
 * True for an object name the kit may delete: not empty, no leading or
 * trailing slash, no empty, `.` or `..` segment.
 */
export function isSafeObjectPath(path: string): boolean {
    if (path === "") return false;
    return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

function decode(text: string): string | null {
    try {
        return decodeURIComponent(text);
    } catch {
        return null;
    }
}

/**
 * The object a field value names in `bucket`, or null: not a string, empty,
 * another bucket (reported through `warn`), another host, or an unsafe path.
 */
export function parseReference(value: unknown, bucket: string, warn?: (why: Dropped) => void): string | null {
    if (typeof value !== "string") return null;
    const text = value.trim();
    if (text === "") return null;

    let refBucket: string | null = null;
    let path: string | null;
    let m: RegExpExecArray | null;
    if ((m = GS.exec(text))) {
        refBucket = m[1] as string;
        path = m[2] ?? "";
    } else if ((m = DOWNLOAD.exec(text))) {
        refBucket = m[1] as string;
        path = decode(m[2] ?? "");
    } else if ((m = CLOUD.exec(text))) {
        refBucket = m[1] as string;
        path = decode(m[2] ?? "");
    } else if (SCHEME.test(text)) {
        return null;
    } else {
        path = text.startsWith("/") ? text.slice(1) : text;
    }

    if (refBucket !== null && refBucket.toLowerCase() !== bucket.toLowerCase()) {
        warn?.("otherBucket");
        return null;
    }
    if (path === null || !isSafeObjectPath(path)) return null;
    return path;
}

function valueAt(data: Record<string, unknown>, fieldPath: string): unknown {
    let current: unknown = data;
    for (const key of fieldPath.split(".")) {
        if (current === null || typeof current !== "object" || Array.isArray(current)) return undefined;
        current = (current as Record<string, unknown>)[key];
    }
    return current;
}

/**
 * The strings found at `fieldPaths` (dotted paths into maps) of a document's
 * data: a string, or the strings of an array. In order, without duplicates.
 */
export function collectReferences(data: Record<string, unknown> | undefined, fieldPaths: string[]): string[] {
    if (!data) return [];
    const found = new Set<string>();
    for (const raw of fieldPaths) {
        const fieldPath = raw.trim();
        if (fieldPath === "") continue;
        const value = valueAt(data, fieldPath);
        const values = Array.isArray(value) ? value : [value];
        for (const v of values) {
            if (typeof v === "string" && v.trim() !== "") found.add(v);
        }
    }
    return [...found];
}
