// The handler as a plain function: what the unit tests call. Importing this
// file has no side effect (it is the package's "./lib" export).
import type { KitLogger } from "../../_common/src/log.js";
import type { Config } from "./config.js";

/** Longest greeting written to the logs. */
export const MAX_GREETING = 200;

/** Writes the greeting to the logs, cut to MAX_GREETING characters. Returns what was logged. */
export function greet(config: Config, log: KitLogger): string {
    const text = config.greeting.trim().slice(0, MAX_GREETING) || "Hello";
    log.info(text);
    return text;
}
