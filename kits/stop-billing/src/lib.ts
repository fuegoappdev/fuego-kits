// What stop-billing does with one budget notification, as plain functions over
// injected calls: what the unit tests call. Importing this file has no side
// effect (it is the package's "./lib" export).
//
// Ported from Fuego's devtools-demo stop-billing function, which follows
// Google's sample "Disable billing usage with notifications". Its decisions are
// kept: a run that cannot read the billing state says so at error level instead
// of assuming billing is on, and a setting that cannot be read is an error,
// never a silent default. One change for the kit: an unreadable billing state
// never unlinks, in either mode (the sample tries the unlink anyway).
import type { KitLogger } from "../../_common/src/log.js";
import type { Mode } from "../../_common/src/mode.js";

/** The fields of a Cloud Billing budget notification the kit reads. */
export interface BudgetNotification {
    costAmount: number;
    budgetAmount: number;
    currencyCode?: string;
    budgetDisplayName?: string;
    costIntervalStart?: string;
    alertThresholdExceeded?: number;
}

/** The configuration of a run (config.ts reads it from the params). */
export interface KitConfig {
    mode: Mode;
    /** Act when costAmount ≥ budgetAmount × threshold. */
    threshold: number;
    /** The project to unlink: the project the kit is installed in. */
    project: string;
    /** HTTPS endpoint told when the stop fires or would fire; empty for none. A secret. */
    notifyUrl: string;
}

/** The project's billing as read through the Cloud Billing API, or why it could not be read. */
export type Billing = { enabled: boolean } | { error: unknown };

/** The body posted to NOTIFY_URL. */
export interface NotifyBody {
    project: string;
    mode: Mode;
    costAmount: number;
    budgetAmount: number;
    currency: string | null;
    action: "would-unlink" | "unlinked" | "unlink-failed";
}

export interface Deps {
    /** Whether billing is on for the project (projects.getBillingInfo), never throwing. */
    readBilling(project: string): Promise<Billing>;
    /** Unlinks the project's billing account (projects.updateBillingInfo, empty account). */
    unlink(project: string): Promise<unknown>;
    /** Posts the body to the URL. May throw: the caller only logs it. */
    notify(url: string, body: NotifyBody): Promise<unknown>;
    log: KitLogger;
}

/** What a notification led to. */
export type Outcome = "none" | "would-unlink" | "unlinked" | "failed";

function isAmount(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value);
}

/**
 * The JSON of a budget notification, from the base64 `data` of the Pub/Sub
 * message. Throws on anything that is not one: no data, not JSON, an amount
 * that is not a number, a negative cost, a budget of zero or less.
 */
export function parseNotification(data: string | undefined | null): BudgetNotification {
    if (typeof data !== "string" || data === "") throw new Error("The Pub/Sub message has no data.");
    let value: unknown;
    try {
        value = JSON.parse(Buffer.from(data, "base64").toString("utf8"));
    } catch {
        throw new Error("The Pub/Sub message data is not JSON encoded in base64.");
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new Error("The message is not a budget notification: its data is not a JSON object.");
    }
    const n = value as Record<string, unknown>;
    if (!isAmount(n.costAmount) || n.costAmount < 0) {
        throw new Error("The message is not a budget notification: costAmount must be a number of 0 or more.");
    }
    if (!isAmount(n.budgetAmount) || n.budgetAmount <= 0) {
        throw new Error("The message is not a budget notification: budgetAmount must be a number above 0.");
    }
    return {
        costAmount: n.costAmount,
        budgetAmount: n.budgetAmount,
        ...(typeof n.currencyCode === "string" ? { currencyCode: n.currencyCode } : {}),
        ...(typeof n.budgetDisplayName === "string" ? { budgetDisplayName: n.budgetDisplayName } : {}),
        ...(typeof n.costIntervalStart === "string" ? { costIntervalStart: n.costIntervalStart } : {}),
        ...(isAmount(n.alertThresholdExceeded) ? { alertThresholdExceeded: n.alertThresholdExceeded } : {}),
    };
}

/** The THRESHOLD param's validation, shared with the wizard (no lookahead: RE2-safe). */
export const THRESHOLD_PATTERN = "^ *(0*[1-9][0-9]*(\\.[0-9]+)?|0+\\.[0-9]*[1-9][0-9]*) *$";

/** Reads THRESHOLD: a decimal number above 0. Throws on anything else. */
export function parseThreshold(raw: string | number): number {
    const text = String(raw).trim();
    const value = Number(text);
    if (!/^[0-9]+(\.[0-9]+)?$/.test(text) || !Number.isFinite(value) || value <= 0) {
        throw new Error(`THRESHOLD is ${JSON.stringify(String(raw))}: it must be a number above 0, such as 1.0 or 0.8.`);
    }
    return value;
}

export interface Step {
    action: "none" | "would-unlink" | "unlink";
    level: "info" | "error";
    message: string;
}

function causeOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * The decision for one notification. Act when the cost reached the budget ×
 * threshold and billing is on; never when billing is off already (the same
 * notification comes back several times a day) or cannot be read.
 */
export function nextStep(
    notification: Pick<BudgetNotification, "costAmount" | "budgetAmount">,
    threshold: number,
    billing: Billing,
    mode: Mode,
): Step {
    const limit = notification.budgetAmount * threshold;
    if (notification.costAmount < limit) {
        return { action: "none", level: "info", message: "Under the threshold: nothing to do." };
    }
    if ("error" in billing) {
        return {
            action: "none",
            level: "error",
            message:
                `Over the threshold, but the project's billing could not be read, so nothing was unlinked (${causeOf(billing.error)}). ` +
                "Check that the Cloud Billing API is enabled and that the kit's service account has the Browser role on the project.",
        };
    }
    if (!billing.enabled) {
        return { action: "none", level: "info", message: "Over the threshold, but billing is already off: nothing to do." };
    }
    if (mode === "enforce") {
        return { action: "unlink", level: "info", message: "Over the threshold: unlinking the project's billing account." };
    }
    return {
        action: "would-unlink",
        level: "info",
        message: "Over the threshold: would unlink the project's billing account. Nothing was changed (simulate mode).",
    };
}

/**
 * One budget notification, end to end. Never throws: every problem is an
 * error log line and the "failed" outcome (the function does not retry; the
 * next notification repeats the decision).
 */
export async function handleNotification(data: string | undefined | null, config: KitConfig, deps: Deps): Promise<Outcome> {
    const { log } = deps;
    let notification: BudgetNotification;
    try {
        notification = parseNotification(data);
    } catch (error) {
        log.error(`${causeOf(error)} Nothing was unlinked.`);
        return "failed";
    }
    const fields = {
        costAmount: notification.costAmount,
        budgetAmount: notification.budgetAmount,
        currency: notification.currencyCode ?? null,
        threshold: config.threshold,
        ...(notification.costIntervalStart ? { costIntervalStart: notification.costIntervalStart } : {}),
    };
    if (notification.costAmount < notification.budgetAmount * config.threshold) {
        log.info(nextStep(notification, config.threshold, { enabled: true }, config.mode).message, fields);
        return "none";
    }
    if (!config.project) {
        log.error("Over the threshold, but the project id is unknown, so nothing was unlinked.", fields);
        return "failed";
    }
    const step = nextStep(notification, config.threshold, await deps.readBilling(config.project), config.mode);
    log[step.level](step.message, { ...fields, project: config.project });
    if (step.action === "none") return step.level === "error" ? "failed" : "none";

    let outcome: Outcome;
    let action: NotifyBody["action"];
    if (step.action === "would-unlink") {
        outcome = "would-unlink";
        action = "would-unlink";
    } else {
        try {
            await deps.unlink(config.project);
            log.info("Billing unlinked: every paid service of the project stops.", { ...fields, project: config.project });
            outcome = "unlinked";
            action = "unlinked";
        } catch (error) {
            log.error(`The unlink failed (${causeOf(error)}).`, { ...fields, project: config.project });
            outcome = "failed";
            action = "unlink-failed";
        }
    }
    if (config.notifyUrl) {
        const body: NotifyBody = {
            project: config.project,
            mode: config.mode,
            costAmount: notification.costAmount,
            budgetAmount: notification.budgetAmount,
            currency: notification.currencyCode ?? null,
            action,
        };
        try {
            await deps.notify(config.notifyUrl, body);
        } catch (error) {
            // Never the URL: it is a secret.
            log.warn(`NOTIFY_URL could not be told (${causeOf(error)}).`, { action });
        }
    }
    return outcome;
}
