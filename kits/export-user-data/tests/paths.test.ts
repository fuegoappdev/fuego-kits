import { describe, expect, it } from "vitest";
import { checkUid, expandUid, firestoreKind, parseQuery, parseStoragePath, safeName, splitList } from "../src/paths.js";

describe("checkUid", () => {
    it("accepts a plain uid", () => {
        expect(checkUid("abc123")).toBe("abc123");
    });
    it("refuses an empty uid, a slash, a non-string and an overlong one", () => {
        expect(() => checkUid("")).toThrow();
        expect(() => checkUid("a/b")).toThrow();
        expect(() => checkUid(42)).toThrow();
        expect(() => checkUid("x".repeat(129))).toThrow();
        expect(() => checkUid("..")).toThrow();
    });
});

describe("expandUid", () => {
    it("replaces {UID} everywhere", () => {
        expect(expandUid("users/{UID}/orders/{UID}", "u1")).toBe("users/u1/orders/u1");
        expect(expandUid("{UID}-pic.png", "u1")).toBe("u1-pic.png");
    });
    it("refuses a bad uid", () => {
        expect(() => expandUid("users/{UID}", "a/b")).toThrow();
        expect(() => expandUid("users/{UID}", "")).toThrow();
    });
});

describe("splitList", () => {
    it("splits on commas, trims and drops empty items", () => {
        expect(splitList(" users/{UID}, ,admins/{UID} ")).toEqual(["users/{UID}", "admins/{UID}"]);
        expect(splitList("")).toEqual([]);
    });
});

describe("firestoreKind", () => {
    it("odd segments are a collection, even a document", () => {
        expect(firestoreKind("users")).toBe("collection");
        expect(firestoreKind("users/u1")).toBe("document");
        expect(firestoreKind("users/u1/orders")).toBe("collection");
        expect(firestoreKind("/users/u1/")).toBe("document");
    });
    it("refuses an empty segment", () => {
        expect(() => firestoreKind("users//u1")).toThrow();
        expect(() => firestoreKind("")).toThrow();
    });
});

describe("parseQuery", () => {
    it("reads collection:field", () => {
        expect(parseQuery("orders:userId")).toEqual({ collection: "orders", field: "userId" });
        expect(parseQuery("shops/s1/orders:owner.uid")).toEqual({ collection: "shops/s1/orders", field: "owner.uid" });
    });
    it("refuses a document path, a missing field or a missing colon", () => {
        expect(() => parseQuery("orders")).toThrow();
        expect(() => parseQuery("orders:")).toThrow();
        expect(() => parseQuery("users/u1:field")).toThrow();
    });
});

describe("parseStoragePath", () => {
    it("reads {DEFAULT} as the default bucket and names another bucket by its first segment", () => {
        expect(parseStoragePath("{DEFAULT}/media/{UID}", "u1")).toEqual({ bucket: null, path: "media/u1" });
        expect(parseStoragePath("my-logs/{UID}-logs.txt", "u1")).toEqual({ bucket: "my-logs", path: "u1-logs.txt" });
    });
    it("refuses a path with no object part", () => {
        expect(() => parseStoragePath("{DEFAULT}", "u1")).toThrow();
        expect(() => parseStoragePath("{DEFAULT}/", "u1")).toThrow();
    });
});

describe("safeName", () => {
    it("keeps ordinary segments and neutralises dot segments and control characters", () => {
        expect(safeName("firestore/users/u1.json")).toBe("firestore/users/u1.json");
        expect(safeName("a/../b")).toBe("a/_../b");
        expect(safeName("a/./b")).toBe("a/_./b");
        expect(safeName("a\\b\u0001c")).toBe("a_b_c");
        expect(safeName("/a//b/")).toBe("a/_/b");
    });
    it("never yields a .. segment", () => {
        for (const raw of ["..", "../..", "x/../../y", "./.."]) {
            expect(safeName(raw).split("/")).not.toContain("..");
        }
    });
});
