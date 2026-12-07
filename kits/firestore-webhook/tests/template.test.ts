import { describe, expect, it } from "vitest";
import { buildChatBody, cut, DEFAULT_TEMPLATES, LIMITS, render, templateContext } from "../src/template.js";
import type { Change } from "../src/payload.js";

const change: Change = {
    id: "evt-1",
    time: "2026-12-06T10:00:00.000Z",
    project: "demo-p",
    database: "(default)",
    document: "users/u1/orders/o1",
    params: { uid: "u1", documentId: "o1" },
    before: { a: "old", n: 1 },
    after: { title: "Hi", a: { b: "deep" }, n: 2, tags: ["x", "y"], "dot.key": "d" },
};
const ctx = templateContext(change, "updated");

describe("render", () => {
    it("fills the documented names", () => {
        expect(render("{{type}} {{path}} {{id}} {{params.uid}}", ctx)).toBe("updated users/u1/orders/o1 o1 u1");
        expect(render("{{ after.a.b }}/{{before.a}}/{{after.n}}", ctx)).toBe("deep/old/2");
        expect(render("{{database}} {{project}} {{time}}", ctx)).toBe("(default) demo-p 2026-12-06T10:00:00.000Z");
        expect(render("{{after.`dot.key`}}", ctx)).toBe("d");
    });
    it("writes maps and arrays as JSON and a missing value as nothing", () => {
        expect(render("{{after.tags}}", ctx)).toBe('["x","y"]');
        expect(render("[{{after.nope}}][{{before.a.b}}][{{params.zzz}}][{{unknown}}]", ctx)).toBe("[][][][]");
        expect(render("{{after.a}}", templateContext({ ...change, after: undefined }, "deleted"))).toBe("");
    });
    it("runs no code and leaves malformed tags alone", () => {
        expect(render("{{constructor.constructor}}{{__proto__}}{{after.__proto__}}", ctx)).toBe("");
        expect(render("{{ }} {{a", ctx)).toBe("{{ }} {{a");
        expect(render("{{after.`x}}", ctx)).toBe("");
    });
    it("escapes the values only", () => {
        const c = templateContext({ ...change, after: { t: "<!channel> & co" } }, "created");
        expect(render("*<{{after.t}}>*", c, (v) => v.toUpperCase())).toBe("*<<!CHANNEL> & CO>*");
    });
});

describe("cut", () => {
    it("cuts by code points and marks the cut", () => {
        expect(cut("abc", 5)).toBe("abc");
        expect(cut("abcdef", 4)).toBe("abc…");
        expect(cut("😀😀😀", 2)).toBe("😀…");
    });
});

describe("buildChatBody", () => {
    it("escapes Slack's control characters in values", () => {
        const c = { ...change, after: { t: "<!channel> & <@U1>" } };
        expect(JSON.parse(buildChatBody("slack", "{{after.t}} <https://x|y>", c, "created"))).toEqual({
            text: "&lt;!channel&gt; &amp; &lt;@U1&gt; <https://x|y>",
        });
    });
    it("never cuts a Slack entity in half", () => {
        const c = { ...change, after: { t: "x".repeat(LIMITS.slack - 3) + "&&&" } };
        const text: string = JSON.parse(buildChatBody("slack", "{{after.t}}", c, "created")).text;
        expect(text.endsWith("x…")).toBe(true);
        expect(text).not.toMatch(/&[a-z]*…$/);
    });
    it("turns off Discord mentions", () => {
        const c = { ...change, after: { t: "@everyone" } };
        expect(JSON.parse(buildChatBody("discord", "{{after.t}}", c, "created"))).toEqual({
            content: "@everyone",
            allowed_mentions: { parse: [] },
        });
    });
    it("uses the default template when none is set and cuts at the limit", () => {
        expect(JSON.parse(buildChatBody("slack", "", change, "updated")).text).toBe(render(DEFAULT_TEMPLATES.slack, ctx));
        const long = { ...change, after: { t: "x".repeat(5000) } };
        expect(Array.from(JSON.parse(buildChatBody("discord", "{{after.t}}", long, "created")).content)).toHaveLength(LIMITS.discord);
        const empty = JSON.parse(buildChatBody("discord", "{{after.nope}}", change, "updated")).content;
        expect(empty.length).toBeGreaterThan(0);
    });
});
