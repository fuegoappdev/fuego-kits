// Param definitions and the configuration read from them. Values are read in
// configFromParams(), inside the handler, never at module load.
import { defineString } from "firebase-functions/params";

export const GREETING = defineString("GREETING", {
    label: "Greeting",
    description: "The text the kit writes to the function logs once a day.",
    default: "Hello from Fuego",
});

export interface Config {
    greeting: string;
}

/** The configuration of a run. Call it inside a handler. */
export function configFromParams(): Config {
    return { greeting: GREETING.value() };
}
