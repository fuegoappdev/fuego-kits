// The handler as a plain function over injected clients: what the unit tests
// call. Importing this file has no side effect (it is the package's "./lib" export).
import type { KitLogger } from "../../_common/src/log.js";
import { parseTemplate } from "../../_common/src/paths.js";
import type { Config } from "./config.js";
import { checkUrl, post } from "./deliver.js";
import { changedFields, parseFieldPath } from "./fields.js";
import { shouldSend } from "./filters.js";
import { buildJsonBody, type Change, changeTypeOf } from "./payload.js";
import { signatureHeader, signingEnabled } from "./sign.js";
import { buildChatBody } from "./template.js";
import { USER_AGENT } from "./version.js";

export { VERSION } from "./version.js";

/** What the handler needs from a document snapshot. */
export interface SnapshotLike {
    exists: boolean;
    data(): Record<string, unknown> | undefined;
}

/** What the handler needs from a Firestore `onDocumentWritten` event. */
export interface WrittenEvent {
    id: string;
    time: string;
    project: string;
    database: string;
    document: string;
    params: Record<string, string>;
    data?: { before?: SnapshotLike; after?: SnapshotLike };
}

export interface Deps {
    fetch: typeof globalThis.fetch;
    /** Milliseconds since the epoch. */
    now: () => number;
    log: KitLogger;
    /** Plain `http:` URLs, on the emulator only. */
    allowHttp: boolean;
}

export type Result =
    | { result: "sent"; status: number }
    | { result: "skipped"; reason: "too_old" | "filtered" | "no_document" }
    | { result: "dropped"; reason: string; status?: number };

function snapshotData(s: SnapshotLike | undefined): Record<string, unknown> | undefined {
    return s?.exists ? (s.data() ?? {}) : undefined;
}

/** Reasons a setting makes every event fail; null when the settings work. */
function configProblem(config: Config, allowHttp: boolean): string | null {
    const url = checkUrl(config.webhookUrl, allowHttp);
    if (url) {
        return `WEBHOOK_URL:${url}`;
    }
    try {
        const segments = parseTemplate(`${config.collectionPath.trim()}/{documentId}`);
        if (segments.length % 2 !== 0) {
            return "COLLECTION_PATH:not_a_collection";
        }
    } catch {
        return "COLLECTION_PATH:invalid";
    }
    try {
        config.watchFields.forEach(parseFieldPath);
    } catch {
        return "WATCH_FIELDS:invalid";
    }
    return null;
}

/**
 * Sends one document change. Throws only when the delivery should be tried
 * again (network error, timeout, 408, 429, 5xx): the function runs with
 * retries on. A wrong setting, an old event or another 4xx is logged and
 * dropped, never retried. Safe to run twice for one event: the receiver
 * de-duplicates on X-Fuego-Event-Id.
 */
export async function handleChange(event: WrittenEvent, config: Config, deps: Deps): Promise<Result> {
    const log = deps.log.with({ eventId: event.id });
    const problem = configProblem(config, deps.allowHttp);
    if (problem) {
        log.error("a setting is not valid; the change is not sent", { problem });
        return { result: "dropped", reason: `config:${problem}` };
    }

    const occurred = Date.parse(event.time);
    if (config.maxEventAgeMinutes > 0 && Number.isFinite(occurred)) {
        const ageMinutes = (deps.now() - occurred) / 60_000;
        if (ageMinutes > config.maxEventAgeMinutes) {
            log.warn("change older than MAX_EVENT_AGE_MINUTES; not sent", {
                ageMinutes: Math.round(ageMinutes),
                maxEventAgeMinutes: config.maxEventAgeMinutes,
            });
            return { result: "skipped", reason: "too_old" };
        }
    }

    const change: Change = {
        id: event.id,
        time: event.time,
        project: event.project,
        database: event.database,
        document: event.document,
        params: { ...event.params },
        before: snapshotData(event.data?.before),
        after: snapshotData(event.data?.after),
    };
    const type = changeTypeOf(change.before, change.after);
    if (!type) {
        return { result: "skipped", reason: "no_document" };
    }
    const fields = changedFields(change.before, change.after);
    const watchFields = config.watchFields.map(parseFieldPath);
    if (!shouldSend(type, fields, { events: config.events, watchFields })) {
        log.debug("change filtered out", { type });
        return { result: "skipped", reason: "filtered" };
    }

    const body =
        config.format === "json"
            ? buildJsonBody(change, { includeBefore: config.includeBefore }, fields)
            : buildChatBody(config.format, config.messageTemplate, change, type);
    const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "User-Agent": USER_AGENT,
        "X-Fuego-Event-Id": event.id,
    };
    if (signingEnabled(config.signingSecret)) {
        headers["X-Fuego-Signature"] = signatureHeader(config.signingSecret.trim(), body, deps.now() / 1000);
    }

    const delivery = await post(config.webhookUrl, body, headers, deps.fetch);
    switch (delivery.outcome) {
        case "ok":
            log.info("change sent", { type, status: delivery.status });
            return { result: "sent", status: delivery.status };
        case "drop":
            log.error("the endpoint refused the change; not retried", { type, status: delivery.status });
            return { result: "dropped", reason: "refused", status: delivery.status };
        case "retry": {
            const why = "status" in delivery ? `status ${delivery.status}` : delivery.reason;
            log.warn("delivery failed; the change will be sent again", { type, why });
            throw new Error(`webhook delivery failed (${why}); retrying`);
        }
    }
}
