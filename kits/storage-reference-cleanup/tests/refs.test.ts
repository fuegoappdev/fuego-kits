import { describe, expect, it } from "vitest";
import { collectReferences, isSafeObjectPath, parseReference } from "../src/refs.js";

const B = "demo.firebasestorage.app";

describe("parseReference", () => {
    const cases: Array<[string, unknown, string | null]> = [
        ["gs URL", `gs://${B}/a/b.png`, "a/b.png"],
        ["gs URL, bucket in another case", `GS://${B}/a/b.png`, "a/b.png"],
        ["download URL", `https://firebasestorage.googleapis.com/v0/b/${B}/o/a%2Fb%20c.png?alt=media&token=abc`, "a/b c.png"],
        ["download URL without a query", `https://firebasestorage.googleapis.com/v0/b/${B}/o/a%2Fb.png`, "a/b.png"],
        ["download URL keeps a plus sign", `https://firebasestorage.googleapis.com/v0/b/${B}/o/a%2Fb+c.png?alt=media`, "a/b+c.png"],
        ["download URL of an appspot.com bucket", "https://firebasestorage.googleapis.com/v0/b/demo.appspot.com/o/x.png?alt=media", null],
        ["emulator download URL", `http://127.0.0.1:9199/v0/b/${B}/o/a%2Fb.png?alt=media&token=t`, "a/b.png"],
        ["storage.googleapis.com URL", `https://storage.googleapis.com/${B}/a/b%20c.png`, "a/b c.png"],
        ["storage.cloud.google.com URL", `https://storage.cloud.google.com/${B}/a/b.png`, "a/b.png"],
        ["bare path", "a/b.png", "a/b.png"],
        ["bare path with a leading slash", "/a/b.png", "a/b.png"],
        ["surrounding spaces", "  a/b.png ", "a/b.png"],
        ["another bucket, gs", "gs://other/a/b.png", null],
        ["another bucket, download URL", "https://firebasestorage.googleapis.com/v0/b/other/o/a%2Fb.png", null],
        ["another bucket, storage.googleapis.com", "https://storage.googleapis.com/other/a/b.png", null],
        ["another host", "https://example.com/a/b.png", null],
        ["download URL on another host", `https://example.com/v0/b/${B}/o/a%2Fb.png`, null],
        ["another scheme", "ftp://x/a.png", null],
        ["empty string", "", null],
        ["spaces only", "   ", null],
        ["a number", 42, null],
        ["null", null, null],
        ["gs URL with no object", `gs://${B}/`, null],
        ["gs URL with no slash", `gs://${B}`, null],
        ["download URL with no object", `https://firebasestorage.googleapis.com/v0/b/${B}/o/`, null],
        ["path ending in a slash", "a/b/", null],
        ["encoded path ending in a slash", `https://firebasestorage.googleapis.com/v0/b/${B}/o/a%2F`, null],
        ["dot-dot segment", "a/../b.png", null],
        ["encoded dot-dot segment", `https://firebasestorage.googleapis.com/v0/b/${B}/o/a%2F..%2Fb.png`, null],
        ["dot segment", "a/./b.png", null],
        ["empty segment", "a//b.png", null],
        ["malformed escape", `https://firebasestorage.googleapis.com/v0/b/${B}/o/a%2`, null],
        ["dot-dot alone", "..", null],
    ];
    it.each(cases)("%s", (_name, value, expected) => {
        expect(parseReference(value, B)).toBe(expected);
    });

    it("reports a reference to another bucket", () => {
        const warnings: string[] = [];
        expect(parseReference("gs://other/a.png", B, (w) => warnings.push(w))).toBeNull();
        expect(warnings).toEqual(["otherBucket"]);
    });

    it("says nothing for an empty value", () => {
        const warnings: string[] = [];
        parseReference("", B, (w) => warnings.push(w));
        parseReference(undefined, B, (w) => warnings.push(w));
        expect(warnings).toEqual([]);
    });
});

describe("isSafeObjectPath", () => {
    it.each([
        ["a/b.png", true],
        ["a", true],
        ["", false],
        ["a/", false],
        ["/a", false],
        ["a/../b", false],
        ["a/./b", false],
        ["a//b", false],
    ])("%s → %s", (path, ok) => expect(isSafeObjectPath(path)).toBe(ok));
});

describe("collectReferences", () => {
    const data = {
        photo: "a.png",
        gallery: ["b.png", "c.png", 3, null, "a.png"],
        images: { cover: "d.png", thumbs: ["e.png"] },
        count: 3,
        empty: "",
    };
    it("reads a string, an array of strings and a map path; drops duplicates and non-strings", () => {
        expect(collectReferences(data, ["photo", "gallery", "images.cover", "images.thumbs", "missing", "images.missing.deep", "count", "empty"])).toEqual([
            "a.png",
            "b.png",
            "c.png",
            "d.png",
            "e.png",
        ]);
    });
    it("ignores blank field paths and undefined data", () => {
        expect(collectReferences(data, [" ", ""])).toEqual([]);
        expect(collectReferences(undefined, ["photo"])).toEqual([]);
    });
    it("trims the field paths", () => {
        expect(collectReferences(data, [" photo "])).toEqual(["a.png"]);
    });
    it("does not walk into a field that is not a map", () => {
        expect(collectReferences({ photo: "a.png" }, ["photo.length"])).toEqual([]);
    });
});
