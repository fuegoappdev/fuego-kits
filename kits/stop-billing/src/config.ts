// Param definitions and the configuration read from them. Values are read in
// configFromParams(), inside the handler, never at module load (the deploy and
// the catalog load this module with an empty environment).
import { defineSecret, defineString, projectID } from "firebase-functions/params";
import { parseMode } from "../../_common/src/mode.js";
import { type KitConfig, parseThreshold, THRESHOLD_PATTERN } from "./lib.js";

export const BUDGET_TOPIC = defineString("BUDGET_TOPIC", {
    label: "Budget topic",
    description:
        "The Pub/Sub topic your budget sends its notifications to. The kit creates it when it is missing; " +
        "then connect the budget to it in the Billing console (Budgets & alerts, Manage notifications).",
    default: "fuego-budget-alerts",
    input: {
        text: {
            validationRegex: "^[a-zA-Z][a-zA-Z0-9._~%+-]{2,254}$",
            validationErrorMessage: "A topic name is 3 to 255 characters, starts with a letter, and uses letters, digits and - _ . ~ + %.",
        },
    },
});

export const MODE = defineString("MODE", {
    label: "Mode",
    description:
        "Simulate reads the project's billing and logs that it would unlink it, and changes nothing. " +
        "Enforce unlinks the billing account, which stops every paid service of the project. Start with Simulate.",
    default: "simulate",
    input: {
        select: {
            options: [
                { label: "Simulate (log only)", value: "simulate" },
                { label: "Enforce (unlink billing)", value: "enforce" },
            ],
        },
    },
});

// A string, not a float param: firebase-tools 15.34 has no float params, and
// the value is checked here and by parseThreshold alike.
export const THRESHOLD = defineString("THRESHOLD", {
    label: "Threshold",
    description:
        "Act when the cost reaches this share of the budget amount: 1.0 at the budget, 0.8 at 80%, 1.2 at 120%. " +
        "Notifications arrive hours after the cost, so a threshold under 1 leaves room for the lag.",
    default: "1.0",
    input: {
        text: {
            validationRegex: THRESHOLD_PATTERN,
            validationErrorMessage: "Enter a number above 0, such as 1.0 or 0.8.",
        },
    },
});

export const NOTIFY_URL = defineSecret("NOTIFY_URL", {
    label: "Notify URL",
    description:
        "An HTTPS address that gets one JSON message when the stop fires or would fire (Slack, a webhook). " +
        "Enter none to send nothing. Stored in Secret Manager.",
});

/** NOTIFY_URL's value, or "" for none: blank or `none` turn it off. */
export function notifyUrlOf(raw: string): string {
    const value = raw.trim();
    return value === "" || value.toLowerCase() === "none" ? "" : value;
}

/** The configuration of a run. Call it inside a handler. Throws on a bad THRESHOLD. */
export function configFromParams(): KitConfig {
    return {
        mode: parseMode(MODE.value()),
        threshold: parseThreshold(THRESHOLD.value()),
        project: projectID.value(),
        notifyUrl: notifyUrlOf(NOTIFY_URL.value()),
    };
}
