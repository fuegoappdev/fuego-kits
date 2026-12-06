import { logger as functionsLogger } from "firebase-functions/logger";
import { type Mode, modePrefix } from "./mode.js";

/** Fields every log entry of a kit carries. */
export interface KitLogContext {
    kit: string;
    instance: string;
    mode?: Mode;
}

type Fields = Record<string, unknown>;
type Sink = Pick<typeof functionsLogger, "debug" | "info" | "warn" | "error">;

/** A structured logger bound to one kit instance (and its mode, if any). */
export interface KitLogger {
    debug(message: string, fields?: Fields): void;
    info(message: string, fields?: Fields): void;
    warn(message: string, fields?: Fields): void;
    error(message: string, fields?: Fields): void;
    /** A logger with more fixed fields (a run id, a page number). */
    with(fields: Fields): KitLogger;
}

/** The instance id the CLI gives every kit function, or `local` outside one. */
export function instanceId(env: NodeJS.ProcessEnv = process.env): string {
    return env.FIREBASE_KIT_INSTANCE_ID?.trim() || "local";
}

/**
 * Builds the logger of a kit instance. Never pass a secret, a token, an email
 * or a document's content in `fields`: logs are readable by every project
 * viewer.
 */
export function kitLogger(context: KitLogContext, sink: Sink = functionsLogger, base: Fields = {}): KitLogger {
    const prefix = context.mode ? `${modePrefix(context.mode)} ` : "";
    const fixed: Fields = { kit: context.kit, instance: context.instance, ...(context.mode ? { mode: context.mode } : {}), ...base };
    const emit = (level: keyof Sink) => (message: string, fields?: Fields) => {
        sink[level](`${prefix}${message}`, { ...fixed, ...fields });
    };
    return {
        debug: emit("debug"),
        info: emit("info"),
        warn: emit("warn"),
        error: emit("error"),
        with: (fields) => kitLogger(context, sink, { ...base, ...fields }),
    };
}
