// Which accounts the kit deletes: one pure function over a user record, the
// rules and the time. The rules are checked in order (anonymous, unverified,
// inactive) and the first that matches names the reason.

const DAY_MS = 86_400_000;

/** The least inactivity INACTIVE_AFTER_DAYS accepts when it is on. */
export const MIN_INACTIVE_DAYS = 90;

/** Why an account is deleted. */
export type Reason = "anonymous" | "unverified" | "inactive";

export const REASONS: readonly Reason[] = ["anonymous", "unverified", "inactive"];

/** The fields of firebase-admin's UserRecord the rules read. */
export interface CleanupUser {
    uid: string;
    email?: string;
    phoneNumber?: string;
    emailVerified: boolean;
    disabled: boolean;
    providerData: ReadonlyArray<{ providerId: string }>;
    customClaims?: Record<string, unknown>;
    metadata: {
        /** UTC date string, as firebase-admin gives it. */
        creationTime?: string | null;
        lastSignInTime?: string | null;
        lastRefreshTime?: string | null;
    };
}

/** The rule settings. A number of days of 0 turns the rule off. */
export interface RuleConfig {
    anonymousAfterDays: number;
    unverifiedAfterDays: number;
    inactiveAfterDays: number;
    /** A custom claim that keeps an account whatever its value; "" for none. */
    protectClaim: string;
}

/** Throws a message naming the setting when a rule cannot be used. */
export function validateRules(rules: RuleConfig): void {
    const days: Array<[string, number]> = [
        ["ANONYMOUS_AFTER_DAYS", rules.anonymousAfterDays],
        ["UNVERIFIED_AFTER_DAYS", rules.unverifiedAfterDays],
        ["INACTIVE_AFTER_DAYS", rules.inactiveAfterDays],
    ];
    for (const [name, value] of days) {
        if (!Number.isInteger(value) || value < 0) {
            throw new Error(`${name} must be a whole number of days, 0 or more (it is ${value}).`);
        }
    }
    if (rules.inactiveAfterDays > 0 && rules.inactiveAfterDays < MIN_INACTIVE_DAYS) {
        throw new Error(
            `INACTIVE_AFTER_DAYS must be 0 (off) or at least ${MIN_INACTIVE_DAYS} days (it is ${rules.inactiveAfterDays}).`,
        );
    }
}

/** True when at least one rule is on. */
export function rulesEnabled(rules: RuleConfig): boolean {
    return rules.anonymousAfterDays > 0 || rules.unverifiedAfterDays > 0 || rules.inactiveAfterDays > 0;
}

/** A timestamp of the user record in milliseconds, or null when missing or unreadable. */
function timeOf(value: string | null | undefined): number | null {
    if (!value) return null;
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
}

/** The last activity: the last token refresh, else the last sign-in, else the creation. */
export function lastActivity(user: CleanupUser): number | null {
    return (
        timeOf(user.metadata.lastRefreshTime) ?? timeOf(user.metadata.lastSignInTime) ?? timeOf(user.metadata.creationTime)
    );
}

/** No provider, no email, no phone. */
export function isAnonymous(user: CleanupUser): boolean {
    return user.providerData.length === 0 && !user.email && !user.phoneNumber;
}

/** Signs in with a password only, and never verified the address. */
function isUnverifiedPassword(user: CleanupUser): boolean {
    if (user.emailVerified) return false;
    const providers = user.providerData.map((p) => p.providerId);
    return providers.includes("password") && providers.every((id) => id === "password");
}

/** True when `time` is at least `days` days before `now`. A missing time is never old. */
function olderThan(time: number | null, days: number, now: number): boolean {
    return time !== null && now - time >= days * DAY_MS;
}

/** The reason the account is deleted, or null when it is kept. */
export function classify(user: CleanupUser, rules: RuleConfig, now: number): Reason | null {
    // Someone disabled it on purpose: keep it.
    if (user.disabled) return null;
    const claim = rules.protectClaim.trim();
    if (claim && user.customClaims && Object.hasOwn(user.customClaims, claim)) return null;

    if (rules.anonymousAfterDays > 0 && isAnonymous(user) && olderThan(lastActivity(user), rules.anonymousAfterDays, now)) {
        return "anonymous";
    }
    if (
        rules.unverifiedAfterDays > 0 &&
        isUnverifiedPassword(user) &&
        olderThan(timeOf(user.metadata.creationTime), rules.unverifiedAfterDays, now)
    ) {
        return "unverified";
    }
    if (rules.inactiveAfterDays > 0 && olderThan(lastActivity(user), rules.inactiveAfterDays, now)) {
        return "inactive";
    }
    return null;
}
