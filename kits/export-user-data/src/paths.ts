// The path settings, written like Delete User Data's: comma-separated lists
// with `{UID}` for the user's id and, in Storage paths, `{DEFAULT}` for the
// default bucket.

/** A uid that can stand in a path: non-empty, no slash, at most 128 characters (Firebase's limit). */
export function checkUid(uid: unknown): string {
    if (typeof uid !== "string" || uid === "" || uid.length > 128 || uid.includes("/") || uid === "." || uid === "..") {
        throw new Error("not a valid user id");
    }
    return uid;
}

/** The template with every `{UID}` replaced by the (checked) uid. */
export function expandUid(template: string, uid: string): string {
    return template.split("{UID}").join(checkUid(uid));
}

/** A comma-separated setting as a list, items trimmed, empty ones dropped. */
export function splitList(raw: string): string[] {
    return raw
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s !== "");
}

function segments(path: string): string[] {
    const parts = path.replace(/^\/+|\/+$/g, "").split("/");
    if (parts.some((p) => p === "")) {
        throw new Error(`empty segment in Firestore path ${JSON.stringify(path)}`);
    }
    return parts;
}

/** The path without leading or trailing slashes, checked for empty segments. */
export function normalizeFirestorePath(path: string): string {
    return segments(path).join("/");
}

/** An odd number of segments is a collection, an even number a document. */
export function firestoreKind(path: string): "collection" | "document" {
    return segments(path).length % 2 === 1 ? "collection" : "document";
}

/** `collection:field`: the documents of the collection whose field equals the uid. */
export function parseQuery(raw: string): { collection: string; field: string } {
    const at = raw.lastIndexOf(":");
    if (at <= 0 || at === raw.length - 1) {
        throw new Error(`a query is collection:field, not ${JSON.stringify(raw)}`);
    }
    const collection = normalizeFirestorePath(raw.slice(0, at));
    if (firestoreKind(collection) !== "collection") {
        throw new Error(`${JSON.stringify(collection)} is not a collection`);
    }
    return { collection, field: raw.slice(at + 1).trim() };
}

/** `{DEFAULT}/media/{UID}` or `bucket/path`: the bucket (null = the default one) and the object path or prefix. */
export function parseStoragePath(template: string, uid: string): { bucket: string | null; path: string } {
    const expanded = expandUid(template, uid).replace(/^\/+/, "");
    const slash = expanded.indexOf("/");
    const first = slash < 0 ? expanded : expanded.slice(0, slash);
    const path = slash < 0 ? "" : expanded.slice(slash + 1).replace(/\/+$/, "");
    if (first === "" || path === "") {
        throw new Error(`a Storage path is {DEFAULT}/path or bucket/path, not ${JSON.stringify(template)}`);
    }
    return { bucket: first === "{DEFAULT}" ? null : first, path };
}

/**
 * A name inside the export: no empty segment, no `.` or `..` segment (each
 * gets a `_` in front), no backslash or control character. Never leaves the
 * export's folder.
 */
export function safeName(raw: string): string {
    return raw
        .replace(/^\/+|\/+$/g, "")
        .split("/")
        .map((seg) => {
            // eslint-disable-next-line no-control-regex
            const clean = seg.replace(/[\u0000-\u001f\u007f\\]/g, "_");
            if (clean === "") return "_";
            if (clean === "." || clean === "..") return `_${clean}`;
            return clean;
        })
        .join("/");
}
