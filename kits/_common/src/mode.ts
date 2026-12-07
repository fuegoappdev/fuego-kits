/**
 * The MODE setting of a kit that deletes or disables anything.
 *
 * `simulate` (the default) does every read, logs what it would do and writes
 * nothing; `enforce` acts. Every log line names the mode (see log.ts).
 */
export type Mode = "simulate" | "enforce";

export const MODES: readonly Mode[] = ["simulate", "enforce"];

/**
 * Parses a MODE value. Anything but exactly `enforce` (case and surrounding
 * spaces ignored) is `simulate`: a typo must never turn deletions on.
 */
export function parseMode(value: string | undefined | null): Mode {
    return value?.trim().toLowerCase() === "enforce" ? "enforce" : "simulate";
}

/** True when the kit may write. */
export function enforces(mode: Mode): boolean {
    return mode === "enforce";
}

/** The prefix of every log message: `[simulate]` or `[enforce]`. */
export function modePrefix(mode: Mode): string {
    return `[${mode}]`;
}

/** The options of the MODE `select` param, for `defineString(..., { input: { select: { options } } })`. */
export const MODE_OPTIONS = [
    { label: "Simulate: log what would change, change nothing", value: "simulate" },
    { label: "Enforce: make the changes", value: "enforce" },
] as const;
