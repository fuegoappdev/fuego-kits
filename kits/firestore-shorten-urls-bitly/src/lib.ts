// Handlers as plain functions over injected clients: what the unit tests call.
// Importing this file has no side effect (it is the package's "./lib" export).
import type { KitLogger } from "../../_common/src/log.js";
import { enforces } from "../../_common/src/mode.js";
import type { Config } from "./config.js";

export interface RunResult {
    changed: number;
}

/** One run of the kit. In simulate mode it reads and logs, and writes nothing. */
export async function runOnce(config: Config, log: KitLogger): Promise<RunResult> {
    // Read what would change here, then act only when enforcing.
    const toChange: string[] = [];
    if (enforces(config.mode)) {
        // Write here.
    }
    log.info(enforces(config.mode) ? "changed" : "would change", { count: toChange.length });
    return { changed: enforces(config.mode) ? toChange.length : 0 };
}
