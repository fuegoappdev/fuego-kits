// The handler as a plain function over an injected database: what the unit
// tests call. Importing this file has no side effect (the package's "./lib" export).
import type { KitLogger } from "../../_common/src/log.js";
import type { Config } from "./config.js";
import { buildEntry, type WrittenEvent } from "./entry.js";

export { changedFields } from "./diff.js";
export { buildEntry, type Entry, type WrittenEvent } from "./entry.js";

/** What recordChange needs from Firestore: create a document, failing when it exists. */
export interface HistoryDb {
    create(path: string, data: Record<string, unknown>): Promise<void>;
}

export type RecordResult = "recorded" | "skipped" | "duplicate";

function alreadyExists(err: unknown): boolean {
    const code = (err as { code?: unknown } | null)?.code;
    return code === 6 || code === "already-exists" || code === "ALREADY_EXISTS";
}

/**
 * Records one write. The entry's id is the event id and it is written with
 * `create`, so a redelivered event adds nothing. Any other failure throws: the
 * function runs with retries on.
 */
export async function recordChange(event: WrittenEvent, config: Config, db: HistoryDb, log: KitLogger): Promise<RecordResult> {
    const entry = buildEntry(event, config);
    if (!entry) {
        log.debug("nothing to record", { eventId: event.id });
        return "skipped";
    }
    try {
        await db.create(entry.path, entry.data);
    } catch (err) {
        if (alreadyExists(err)) {
            log.info("already recorded", { eventId: event.id });
            return "duplicate";
        }
        log.error("could not record the change", { eventId: event.id, error: err instanceof Error ? err.message : String(err) });
        throw err;
    }
    log.info("recorded", { eventId: event.id, type: entry.data.type, fields: (entry.data.changedFields as string[]).length, truncated: entry.data.truncated === true });
    return "recorded";
}
