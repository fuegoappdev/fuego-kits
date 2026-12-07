import { describe, expect, it } from "vitest";
import { checkPrefixTemplate, isAllowed, normalizeAllowedPrefix, resolvePrefix } from "../src/prefix.js";

const TRIGGER = "users/{uid}/posts/{documentId}";

describe("checkPrefixTemplate", () => {
    it.each([
        ["posts/{documentId}/"],
        ["users/{uid}/posts/{documentId}/"],
        ["{uid}/{documentId}/files/"],
    ])("accepts %s", (template) => expect(checkPrefixTemplate(template, TRIGGER)).toBeNull());

    it.each([
        ["no wildcard", "posts/all/", /wildcard/],
        ["a wildcard the trigger path does not have", "posts/{postId}/", /\{postId\}/],
        ["no {documentId}: one deletion would reach every document's files", "users/{uid}/", /\{documentId\}/],
        ["no trailing slash", "posts/{documentId}", /end with/],
        ["a leading slash", "/posts/{documentId}/", /start with/],
        ["an empty segment", "posts//{documentId}/", /empty segment/],
        ["a dot-dot segment", "../{documentId}/", /\.\./],
        ["a dot segment", "./{documentId}/", /\./],
        ["a partial wildcard", "posts/x{documentId}/", /whole/],
        ["only a slash", "/", /start with/],
    ])("refuses %s", (_name, template, why) => {
        expect(checkPrefixTemplate(template, TRIGGER)).toMatch(why);
    });
});

describe("resolvePrefix", () => {
    it("fills the template from the event params", () => {
        expect(resolvePrefix("users/{uid}/posts/{documentId}/", { uid: "u1", documentId: "p1" })).toEqual({ prefix: "users/u1/posts/p1/" });
    });
    it.each([
        ["a missing value", { uid: "u1" }],
        ["an empty value", { uid: "u1", documentId: "" }],
        ["a value with a slash", { uid: "u1", documentId: "a/b" }],
        ["a dot-dot value", { uid: "u1", documentId: ".." }],
        ["a dot value", { uid: "u1", documentId: "." }],
    ])("refuses %s", (_name, params) => {
        expect(resolvePrefix("users/{uid}/posts/{documentId}/", params)).toHaveProperty("refused");
    });
    it("refuses a template it cannot read", () => {
        expect(resolvePrefix("posts/{documentId}", { documentId: "p1" })).toHaveProperty("refused");
        expect(resolvePrefix("", {})).toHaveProperty("refused");
    });
});

describe("ALLOWED_PREFIX", () => {
    it.each([
        ["", ""],
        ["  ", ""],
        ["uploads", "uploads/"],
        ["uploads/", "uploads/"],
        ["/uploads/posts", "uploads/posts/"],
    ])("%j is the folder %j", (value, folder) => expect(normalizeAllowedPrefix(value)).toBe(folder));

    it.each([["a//b"], ["../a"], ["a/./b"], ["/"]])("refuses %j", (value) => expect(() => normalizeAllowedPrefix(value)).toThrow());

    it("matches on a folder boundary", () => {
        const allowed = normalizeAllowedPrefix("uploads");
        expect(isAllowed("uploads/a.png", allowed)).toBe(true);
        expect(isAllowed("uploads/posts/a.png", allowed)).toBe(true);
        expect(isAllowed("uploads-private/a.png", allowed)).toBe(false);
        expect(isAllowed("uploads", allowed)).toBe(false);
        expect(isAllowed("other/a.png", allowed)).toBe(false);
    });
    it("an empty value allows the whole bucket", () => {
        expect(isAllowed("a.png", "")).toBe(true);
    });
});
