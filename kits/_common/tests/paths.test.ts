import { describe, expect, it } from "vitest";
import { fillTemplate, matchPath, parseTemplate, templateParams } from "../src/paths.js";

describe("paths", () => {
    it("matches a path and returns the wildcards", () => {
        expect(matchPath("users/{uid}/orders/{orderId}", "users/a/orders/7")).toEqual({ uid: "a", orderId: "7" });
        expect(matchPath("users/{uid}", "users/a/orders/7")).toBeNull();
        expect(matchPath("users/{uid}", "posts/a")).toBeNull();
        expect(matchPath("users/{uid}", "users/")).toBeNull();
    });
    it("fills a template and refuses empty or slashed values", () => {
        expect(fillTemplate("history/{uid}/v", { uid: "a" })).toBe("history/a/v");
        expect(() => fillTemplate("h/{uid}", {})).toThrow(/no value/);
        expect(() => fillTemplate("h/{uid}", { uid: "" })).toThrow(/no value/);
        expect(() => fillTemplate("h/{uid}", { uid: "a/b" })).toThrow(/slash/);
    });
    it("refuses bad templates", () => {
        expect(() => parseTemplate("users//x")).toThrow(/empty segment/);
        expect(() => parseTemplate("/users")).toThrow(/empty segment/);
        expect(() => parseTemplate("users/a{b}")).toThrow(/whole/);
        expect(() => parseTemplate("a/{x}/b/{x}")).toThrow(/twice/);
        expect(templateParams("a/{x}/b/{y}")).toEqual(["x", "y"]);
    });
});
