import { describe, expect, it } from "vitest";
import { changedFields, sameValue } from "../src/diff.js";

class Timestamp {
    constructor(public seconds: number, public nanoseconds: number) {}
    toDate() { return new Date(this.seconds * 1000); }
}
const ref = (path: string) => ({ path, firestore: {}, collection: () => null });
const geo = (latitude: number, longitude: number) => ({ latitude, longitude, isEqual: () => false });

describe("changedFields", () => {
    it("lists added, removed and changed top-level fields, sorted", () => {
        expect(changedFields({ a: 1, b: 2, c: 3 }, { a: 1, b: 5, d: 4 })).toEqual(["b", "c", "d"]);
    });
    it("lists every field of a created or deleted document", () => {
        expect(changedFields(undefined, { b: 1, a: 2 })).toEqual(["a", "b"]);
        expect(changedFields({ x: 1 }, undefined)).toEqual(["x"]);
    });
    it("reports nested maps at the deepest changed path", () => {
        expect(changedFields({ m: { a: { b: 1, c: 2 } } }, { m: { a: { b: 1, c: 3 }, n: true } })).toEqual(["m.a.c", "m.n"]);
    });
    it("reports a map replaced by another type at the map", () => {
        expect(changedFields({ m: { a: 1 } }, { m: 3 })).toEqual(["m"]);
    });
    it("compares arrays as a whole", () => {
        expect(changedFields({ l: [1, 2, { a: 1 }] }, { l: [1, 2, { a: 2 }] })).toEqual(["l"]);
        expect(changedFields({ l: [1, 2] }, { l: [1, 2] })).toEqual([]);
    });
    it("compares timestamps, references, geopoints and bytes by value", () => {
        const before = { t: new Timestamp(1, 5), r: ref("users/a"), g: geo(1, 2), b: Buffer.from("x") };
        const same = { t: new Timestamp(1, 5), r: ref("users/a"), g: geo(1, 2), b: Buffer.from("x") };
        expect(changedFields(before, same)).toEqual([]);
        expect(changedFields(before, { ...same, t: new Timestamp(1, 6), r: ref("users/b") })).toEqual(["r", "t"]);
    });
    it("tells values of different types apart", () => {
        expect(changedFields({ a: "1", b: "NaN", c: null }, { a: 1, b: Number.NaN, c: false })).toEqual(["a", "b", "c"]);
        expect(changedFields({ t: new Timestamp(0, 0) }, { t: "1970-01-01T00:00:00.000Z" })).toEqual(["t"]);
    });
    it("ignores key order and treats NaN as equal to NaN", () => {
        expect(changedFields({ m: { a: 1, b: 2 }, n: Number.NaN }, { n: Number.NaN, m: { b: 2, a: 1 } })).toEqual([]);
        expect(sameValue([{ a: 1, b: 2 }], [{ b: 2, a: 1 }])).toBe(true);
    });
    it("quotes segments that are not plain identifiers", () => {
        expect(changedFields({}, { "a.b": 1, "x-y": { k: 1 } })).toEqual(["`a.b`", "`x-y`"]);
    });
});
