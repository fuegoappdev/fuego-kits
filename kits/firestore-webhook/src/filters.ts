// Which changes are sent: EVENTS, then WATCH_FIELDS for updates.
import { overlaps, parseFieldPath } from "./fields.js";
import type { ChangeType } from "./payload.js";

export interface FilterConfig {
    events: readonly ChangeType[];
    /** Parsed field paths; empty sends every update. */
    watchFields: readonly string[][];
}

export function shouldSend(type: ChangeType, changed: readonly string[], config: FilterConfig): boolean {
    if (!config.events.includes(type)) {
        return false;
    }
    if (type !== "updated" || config.watchFields.length === 0) {
        return true;
    }
    const paths = changed.map(parseFieldPath);
    return config.watchFields.some((w) => paths.some((p) => overlaps(w, p)));
}
