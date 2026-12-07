// Message templates of the chat formats: `{{after.title}} changed`.
//
// A tag names a value by a field path, nothing else: no expressions, no
// helpers, no HTML. A missing value renders as nothing.
import { type PlainJSON, toPlainJSON } from "../../_common/src/firestore-json.js";
import { parseFieldPath } from "./fields.js";
import type { Change, ChangeType } from "./payload.js";

export type ChatFormat = "slack" | "discord";

/** Longest message text: Slack's `text` (40,000 characters), Discord's `content` (2,000). */
export const LIMITS: Record<ChatFormat, number> = { slack: 40_000, discord: 2_000 };

export const DEFAULT_TEMPLATES: Record<ChatFormat, string> = {
    slack: "Document {{type}}: `{{path}}`",
    discord: "Document {{type}}: `{{path}}`",
};

type Context = { [key: string]: PlainJSON };

/** What a template can name. */
export function templateContext(change: Change, type: ChangeType): Context {
    return {
        type,
        path: change.document,
        document: change.document,
        id: change.document.split("/").pop() ?? "",
        eventId: change.id,
        time: change.time,
        project: change.project,
        database: change.database,
        params: change.params,
        after: change.after === undefined ? null : toPlainJSON(change.after),
        before: change.before === undefined ? null : toPlainJSON(change.before),
    };
}

function lookup(ctx: Context, path: string): PlainJSON | undefined {
    let segments: string[];
    try {
        segments = parseFieldPath(path);
    } catch {
        return undefined;
    }
    let value: PlainJSON | undefined = ctx;
    for (const seg of segments) {
        if (value === null || typeof value !== "object" || Array.isArray(value) || !Object.hasOwn(value, seg)) {
            return undefined;
        }
        value = (value as Context)[seg];
    }
    return value;
}

function show(value: PlainJSON | undefined): string {
    if (value === undefined || value === null) {
        return "";
    }
    return typeof value === "object" ? JSON.stringify(value) : String(value);
}

const TAG = /\{\{\s*([^{}\s][^{}]*?)\s*\}\}/g;

/** Fills a template; `escape` is applied to each value, never to the template's own text. */
export function render(template: string, ctx: Context, escape: (v: string) => string = (v) => v): string {
    return template.replace(TAG, (_, path: string) => escape(show(lookup(ctx, path))));
}

/** At most `max` code points; a cut text ends with "…". */
export function cut(text: string, max: number): string {
    const points = Array.from(text);
    return points.length <= max ? text : points.slice(0, max - 1).join("") + "…";
}

/** Slack's control characters, as its formatting guide asks. */
export function escapeSlack(text: string): string {
    return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Cuts for the format; a Slack cut never leaves half an `&amp;` behind. */
function cutFor(format: ChatFormat, text: string): string {
    const out = cut(text, LIMITS[format]);
    return format === "slack" && out !== text ? out.replace(/&[a-z]*…$/, "…") : out;
}

/** The JSON body of a Slack or Discord incoming webhook. */
export function buildChatBody(format: ChatFormat, template: string, change: Change, type: ChangeType): string {
    const ctx = templateContext(change, type);
    const source = template.trim() === "" ? DEFAULT_TEMPLATES[format] : template;
    let text = cutFor(format, render(source, ctx, format === "slack" ? escapeSlack : undefined));
    if (text.trim() === "") {
        // Both services refuse an empty message.
        text = cutFor(format, render(DEFAULT_TEMPLATES[format], ctx, format === "slack" ? escapeSlack : undefined));
    }
    // Discord: a document's "@everyone" or "<@id>" must not ping anyone.
    return JSON.stringify(format === "slack" ? { text } : { content: text, allowed_mentions: { parse: [] } });
}
