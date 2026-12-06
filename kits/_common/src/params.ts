/**
 * Reading param values inside a handler.
 *
 * `firebase deploy` hands a list param to the function as a JSON array, which
 * `ListParam.value()` parses. The Functions emulator (firebase-tools 15.34.1)
 * passes the `.env` text as written (`created,updated`), on which `value()`
 * throws. `listValue()` reads that form as a comma-separated list, so a kit
 * with a list param runs on the emulator too. Call it inside a handler only.
 */
export function listValue(param: { name: string; value(): string[] }, env: NodeJS.ProcessEnv = process.env): string[] {
    try {
        return param.value();
    } catch {
        const raw = env[param.name] ?? "";
        return raw.trim() === "" ? [] : raw.split(",");
    }
}
