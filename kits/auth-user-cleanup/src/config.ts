// Param definitions and the configuration read from them. Values are read in
// configFromParams(), inside a handler, never at module load (the deploy and
// the catalog load this module with an empty environment).
import { defineBoolean, defineInt, defineString } from "firebase-functions/params";
import { parseMode } from "../../_common/src/mode.js";
import type { CleanupConfig } from "./lib.js";
import { MIN_INACTIVE_DAYS } from "./rules.js";

export const SCHEDULE = defineString("SCHEDULE", {
    label: "Schedule",
    description:
        "When a clean-up run starts, in Cloud Scheduler syntax: `every 24 hours`, `every monday 03:00`, or a crontab line such as `0 3 * * *` (UTC).",
    default: "every 24 hours",
});

export const MODE = defineString("MODE", {
    label: "Mode",
    description:
        "Simulate lists every account and logs how many each rule would delete, and deletes nothing. " +
        "Enforce deletes them, and a deleted account cannot be restored. Start with Simulate and read the first run's log.",
    default: "simulate",
    input: {
        select: {
            options: [
                { label: "Simulate (log only)", value: "simulate" },
                { label: "Enforce (delete accounts)", value: "enforce" },
            ],
        },
    },
});

const DAYS = { validationRegex: "^[0-9]{1,5}$", validationErrorMessage: "Enter a whole number of days, 0 or more." };

export const ANONYMOUS_AFTER_DAYS = defineInt("ANONYMOUS_AFTER_DAYS", {
    label: "Anonymous accounts after (days)",
    description:
        "Delete anonymous accounts (no email, no phone, no sign-in provider) not used for this many days. 0 turns the rule off.",
    default: 30,
    input: { text: DAYS },
});

export const UNVERIFIED_AFTER_DAYS = defineInt("UNVERIFIED_AFTER_DAYS", {
    label: "Unverified password accounts after (days)",
    description:
        "Delete email and password accounts whose address was never verified, this many days after they were created. " +
        "Accounts that also sign in another way are kept. 0 turns the rule off.",
    default: 30,
    input: { text: DAYS },
});

export const INACTIVE_AFTER_DAYS = defineInt("INACTIVE_AFTER_DAYS", {
    label: "Any account inactive after (days)",
    description:
        `Delete ANY account, verified or not, not used for this many days. 0 turns the rule off; when on, at least ${MIN_INACTIVE_DAYS}.`,
    default: 0,
    input: {
        text: {
            validationRegex: "^(0|9[0-9]|[1-9][0-9]{2,4})$",
            validationErrorMessage: `Enter 0 (off) or at least ${MIN_INACTIVE_DAYS} days.`,
        },
    },
});

export const PROTECT_CLAIM = defineString("PROTECT_CLAIM", {
    label: "Protecting custom claim",
    description:
        "Accounts carrying this custom claim, whatever its value, are never deleted (for example `keep`). Empty: none.",
    default: "",
});

export const MAX_DELETIONS_PER_RUN = defineInt("MAX_DELETIONS_PER_RUN", {
    label: "Most deletions per run",
    description:
        "A run deletes at most this many accounts, then stops with an error in the logs. The next run goes on from the start.",
    default: 1000,
    input: { text: { validationRegex: "^[1-9][0-9]{0,6}$", validationErrorMessage: "Enter a whole number, 1 or more." } },
});

export const DELETE_ONE_BY_ONE = defineBoolean("DELETE_ONE_BY_ONE", {
    label: "Delete one by one",
    description:
        "Yes: one deletion per account, about 10 per second, so functions listening for deleted users (such as Delete User Data) run for each. " +
        "No: one bulk call per page of 1,000, faster, but those functions may not run.",
    default: true,
});

export const TENANT_ID = defineString("TENANT_ID", {
    label: "Tenant ID",
    description: "With Identity Platform multi-tenancy, the tenant to clean up. Empty: the project's own users.",
    default: "",
});

/** The configuration of a run. Call it inside a handler. */
export function configFromParams(): CleanupConfig {
    return {
        mode: parseMode(MODE.value()),
        rules: {
            anonymousAfterDays: ANONYMOUS_AFTER_DAYS.value(),
            unverifiedAfterDays: UNVERIFIED_AFTER_DAYS.value(),
            inactiveAfterDays: INACTIVE_AFTER_DAYS.value(),
            protectClaim: PROTECT_CLAIM.value(),
        },
        maxDeletionsPerRun: MAX_DELETIONS_PER_RUN.value(),
        deleteOneByOne: DELETE_ONE_BY_ONE.value(),
    };
}

/** The tenant id, or "" for the project's own users. */
export function tenantId(): string {
    return TENANT_ID.value().trim();
}
