// Param definitions and the configuration read from them.
//
// Params are only defined here; their values are read in configFromParams(),
// which is called inside a handler, never at module load (the deploy and the
// catalog load this module with an empty environment).
import { defineString } from "firebase-functions/params";
import { MODE_OPTIONS, parseMode, type Mode } from "../../_common/src/mode.js";

export const MODE = defineString("MODE", {
    label: "Mode",
    description: "Simulate logs what the kit would change and changes nothing. Switch to Enforce once the logs look right.",
    default: "simulate",
    input: { select: { options: [...MODE_OPTIONS] } },
});

export interface Config {
    mode: Mode;
}

/** The configuration of a run. Call it inside a handler. */
export function configFromParams(): Config {
    return { mode: parseMode(MODE.value()) };
}
