/**
 * Firestore values → plain JSON, the documented form every Fuego kit sends out
 * (webhooks, exports):
 *
 * - Timestamp → ISO 8601 string (UTC, millisecond precision when the
 *   nanoseconds allow, otherwise full nanoseconds)
 * - DocumentReference → its path (`users/alice`)
 * - GeoPoint → `{ latitude, longitude }`
 * - bytes (Buffer, Uint8Array, Firestore Bytes) → base64 string
 * - VectorValue → array of numbers
 * - NaN and ±Infinity → the strings `"NaN"`, `"Infinity"`, `"-Infinity"`
 *   (JSON has no such numbers)
 * - maps and arrays → converted member by member
 *
 * Duck-typed, so it works with any copy of firebase-admin and needs none in tests.
 */
export type PlainJSON = null | boolean | number | string | PlainJSON[] | { [key: string]: PlainJSON };

interface TimestampLike {
    seconds: number;
    nanoseconds: number;
    toDate(): Date;
}

function isTimestamp(v: object): v is TimestampLike {
    const t = v as Partial<TimestampLike>;
    return typeof t.seconds === "number" && typeof t.nanoseconds === "number" && typeof t.toDate === "function";
}

function isReference(v: object): v is { path: string; firestore: unknown } {
    const r = v as { path?: unknown; firestore?: unknown; collection?: unknown };
    return typeof r.path === "string" && r.firestore !== undefined && typeof r.collection === "function";
}

function isGeoPoint(v: object): v is { latitude: number; longitude: number } {
    const g = v as { latitude?: unknown; longitude?: unknown; isEqual?: unknown };
    return typeof g.latitude === "number" && typeof g.longitude === "number" && typeof g.isEqual === "function";
}

function isVector(v: object): v is { toArray(): number[] } {
    const x = v as { toArray?: unknown; constructor?: { name?: string } };
    return typeof x.toArray === "function" && x.constructor?.name === "VectorValue";
}

function isBytesLike(v: object): v is { toBase64(): string } {
    return typeof (v as { toBase64?: unknown }).toBase64 === "function";
}

/** The ISO 8601 form of a Timestamp. */
export function timestampToISO(t: { seconds: number; nanoseconds: number }): string {
    const millis = new Date(t.seconds * 1000).toISOString(); // …T…:SS.000Z
    const base = millis.slice(0, 19);
    if (t.nanoseconds % 1_000_000 === 0) {
        return `${base}.${String(t.nanoseconds / 1_000_000).padStart(3, "0")}Z`;
    }
    return `${base}.${String(t.nanoseconds).padStart(9, "0")}Z`;
}

export function toPlainJSON(value: unknown): PlainJSON {
    if (value === null || value === undefined) {
        return null;
    }
    switch (typeof value) {
        case "boolean":
        case "string":
            return value;
        case "number":
            return Number.isFinite(value) ? value : String(value);
        case "bigint":
            return value.toString();
        case "object":
            break;
        default:
            return null;
    }
    const v = value as object;
    if (Array.isArray(v)) {
        return v.map(toPlainJSON);
    }
    if (v instanceof Uint8Array) {
        return Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString("base64");
    }
    if (v instanceof Date) {
        return v.toISOString();
    }
    if (isTimestamp(v)) {
        return timestampToISO(v);
    }
    if (isReference(v)) {
        return v.path;
    }
    if (isGeoPoint(v)) {
        return { latitude: v.latitude, longitude: v.longitude };
    }
    if (isVector(v)) {
        return v.toArray().map(toPlainJSON);
    }
    if (isBytesLike(v)) {
        return v.toBase64();
    }
    const out: { [key: string]: PlainJSON } = {};
    for (const [key, member] of Object.entries(v)) {
        out[key] = toPlainJSON(member);
    }
    return out;
}
