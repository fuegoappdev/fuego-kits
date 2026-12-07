import { DocumentReference, Firestore, GeoPoint, Timestamp, FieldValue } from "firebase-admin/firestore";
import { describe, expect, it } from "vitest";
import { timestampToISO, toPlainJSON } from "../src/firestore-json.js";

const db = new Firestore({ projectId: "demo-fuego-kits" });

describe("toPlainJSON", () => {
    it("writes timestamps as ISO 8601", () => {
        expect(toPlainJSON(new Timestamp(1_700_000_000, 123_000_000))).toBe("2023-11-14T22:13:20.123Z");
        expect(timestampToISO({ seconds: 0, nanoseconds: 5 })).toBe("1970-01-01T00:00:00.000000005Z");
    });
    it("writes references as paths and geopoints as objects", () => {
        const ref: DocumentReference = db.doc("users/alice");
        expect(toPlainJSON(ref)).toBe("users/alice");
        expect(toPlainJSON(new GeoPoint(45.5, 9.2))).toEqual({ latitude: 45.5, longitude: 9.2 });
    });
    it("writes bytes as base64 and vectors as arrays", () => {
        expect(toPlainJSON(Buffer.from("hi"))).toBe("aGk=");
        expect(toPlainJSON(new Uint8Array([1, 2, 3]))).toBe("AQID");
        expect(toPlainJSON(FieldValue.vector([0.5, 1]))).toEqual([0.5, 1]);
    });
    it("converts nested maps and arrays, and non-finite numbers", () => {
        expect(
            toPlainJSON({ a: [1, { t: new Timestamp(0, 0) }], b: { c: null, d: undefined }, n: NaN, i: -Infinity }),
        ).toEqual({ a: [1, { t: "1970-01-01T00:00:00.000Z" }], b: { c: null, d: null }, n: "NaN", i: "-Infinity" });
    });
});
