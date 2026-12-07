// Realtime Database: each path's value as `database/<path>.json`.
import { expandUid } from "../paths.js";
import { ExportError, type SourceContext } from "./types.js";

export interface DatabaseLike {
    ref(path: string): { get(): Promise<{ val(): unknown }> };
}

export async function exportDatabase(ctx: SourceContext, paths: string[], db: DatabaseLike): Promise<void> {
    for (const template of paths) {
        const path = expandUid(template, ctx.uid).replace(/^\/+|\/+$/g, "");
        if (path === "" || /[.#$[\]]/.test(path) || path.split("/").includes("")) {
            throw new ExportError("invalid-settings", `RTDB_PATHS: ${JSON.stringify(template)} is not a database path`);
        }
        const value = (await db.ref(path).get()).val();
        if (value === null || value === undefined) {
            ctx.notes.push({ source: "database", path, note: "missing" });
            continue;
        }
        await ctx.sink.put(`database/${path}.json`, `${JSON.stringify(value)}\n`);
    }
}
