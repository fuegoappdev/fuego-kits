// Authentication: the user record, without the password hash and salt.
import type { SourceContext } from "./types.js";

export interface AuthLike {
    getUser(uid: string): Promise<{ toJSON(): object }>;
}

const DROPPED = new Set(["passwordHash", "passwordSalt"]);

export async function exportAuth(ctx: SourceContext, auth: AuthLike): Promise<void> {
    let record: Record<string, unknown>;
    try {
        record = (await auth.getUser(ctx.uid)).toJSON() as Record<string, unknown>;
    } catch (err) {
        if ((err as { code?: string }).code === "auth/user-not-found") {
            ctx.notes.push({ source: "auth", path: ctx.uid, note: "missing" });
            return;
        }
        throw err;
    }
    const kept = Object.fromEntries(Object.entries(record).filter(([key]) => !DROPPED.has(key)));
    await ctx.sink.put("auth.json", `${JSON.stringify(kept, null, 2)}\n`);
}
