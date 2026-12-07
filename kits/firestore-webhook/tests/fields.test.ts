import { describe, expect, it } from "vitest";
import { changedFields, formatFieldPath, overlaps, parseFieldPath } from "../src/fields.js";

describe("field paths", () => {
    it("formats plain segments with dots and quotes the others", () => {
        expect(formatFieldPath(["a", "b_1"])).toBe("a.b_1");
        expect(formatFieldPath(["a.b", "c d", "1x", "q`\\"])).toBe("`a.b`.`c d`.`1x`.`q\\`\\\\`");
    });
    it("parses what it formats", () => {
        for (const segs of [["a"], ["a", "b"], ["a.b", "c"], ["q`\\", "x y"]]) {
            expect(parseFieldPath(formatFieldPath(segs))).toEqual(segs);
        }
        expect(parseFieldPath(" address.city ")).toEqual(["address", "city"]);
    });
    it("refuses malformed paths", () => {
        for (const bad of ["", "a..b", "a.", ".a", "`a", "`a`b"]) {
            expect(() => parseFieldPath(bad), bad).toThrow();
        }
    });
    it("overlaps when one path is a prefix of the other", () => {
        expect(overlaps(["a"], ["a", "b"])).toBe(true);
        expect(overlaps(["a", "b"], ["a"])).toBe(true);
        expect(overlaps(["a", "b"], ["a", "c"])).toBe(false);
        expect(overlaps(["ab"], ["a"])).toBe(false);
    });
});

describe("changedFields", () => {
    it("lists the top-level fields of a created or deleted document", () => {
        expect(changedFields(undefined, { b: 1, a: { x: 1 } })).toEqual(["a", "b"]);
        expect(changedFields({ z: 1 }, undefined)).toEqual(["z"]);
    });
    it("lists the deepest changed paths of an update", () => {
        const before = { title: "a", same: 1, address: { city: "Rome", zip: "1" }, tags: ["x"], gone: true };
        const after = { title: "b", same: 1, address: { city: "Milan", zip: "1" }, tags: ["x", "y"], added: null };
        expect(changedFields(before, after)).toEqual(["added", "address.city", "gone", "tags", "title"]);
    });
    it("treats a map replaced by a scalar as one change", () => {
        expect(changedFields({ a: { b: 1 } }, { a: 2 })).toEqual(["a"]);
    });
    it("compares Firestore values by their JSON form", () => {
        class Timestamp {
            constructor(readonly seconds: number, readonly nanoseconds = 0) {}
            toDate() {
                return new Date(this.seconds * 1000);
            }
        }
        const ts = (s: number) => new Timestamp(s);
        expect(changedFields({ t: ts(1) }, { t: ts(1) })).toEqual([]);
        expect(changedFields({ t: ts(1) }, { t: ts(2) })).toEqual(["t"]);
    });
    it("quotes keys that hold dots", () => {
        expect(changedFields({ "a.b": 1 }, { "a.b": 2 })).toEqual(["`a.b`"]);
    });
});
