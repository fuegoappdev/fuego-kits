// The classification table: which accounts each rule deletes. Every row is a test.
import { describe, expect, it } from "vitest";
import { type CleanupUser, classify, type RuleConfig, rulesEnabled, validateRules } from "../src/rules.js";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-06T12:00:00Z");
const ago = (days: number, extraMs = 0) => new Date(NOW - days * DAY - extraMs).toUTCString();

const RULES: RuleConfig = {
    anonymousAfterDays: 30,
    unverifiedAfterDays: 14,
    inactiveAfterDays: 0,
    protectClaim: "keep",
};

function user(overrides: Partial<CleanupUser> & { metadata?: Partial<CleanupUser["metadata"]> } = {}): CleanupUser {
    const { metadata, ...rest } = overrides;
    return {
        uid: "u1",
        disabled: false,
        emailVerified: false,
        providerData: [],
        customClaims: undefined,
        ...rest,
        metadata: { creationTime: ago(400), lastSignInTime: ago(400), lastRefreshTime: null, ...metadata },
    };
}

const anonymous = (lastActivityDays: number, extraMs = 0) =>
    user({ metadata: { creationTime: ago(500), lastSignInTime: ago(500), lastRefreshTime: ago(lastActivityDays, extraMs) } });
const password = (createdDays: number, verified = false, others: string[] = []) =>
    user({
        email: "a@example.com",
        emailVerified: verified,
        providerData: [{ providerId: "password" }, ...others.map((providerId) => ({ providerId }))],
        metadata: { creationTime: ago(createdDays), lastSignInTime: ago(0), lastRefreshTime: ago(0) },
    });

interface Row {
    name: string;
    user: CleanupUser;
    rules?: Partial<RuleConfig>;
    expected: ReturnType<typeof classify>;
}

const rows: Row[] = [
    // Anonymous: no provider, no email, no phone; age from the last activity.
    { name: "anonymous, last refresh 31 days ago", user: anonymous(31), expected: "anonymous" },
    { name: "anonymous, last refresh exactly 30 days ago", user: anonymous(30), expected: "anonymous" },
    { name: "anonymous, last refresh 30 days minus 1 second ago", user: anonymous(30, -1000), expected: null },
    { name: "anonymous, active yesterday although created long ago", user: anonymous(1), expected: null },
    {
        name: "anonymous without refresh time: falls back to the last sign-in",
        user: user({ metadata: { creationTime: ago(500), lastSignInTime: ago(40), lastRefreshTime: null } }),
        expected: "anonymous",
    },
    {
        name: "anonymous without refresh time, recent sign-in",
        user: user({ metadata: { creationTime: ago(500), lastSignInTime: ago(5), lastRefreshTime: null } }),
        expected: null,
    },
    {
        name: "anonymous with only a creation time",
        user: user({ metadata: { creationTime: ago(40), lastSignInTime: "", lastRefreshTime: undefined } }),
        expected: "anonymous",
    },
    {
        name: "anonymous with no timestamp at all never matches",
        user: user({ metadata: { creationTime: "", lastSignInTime: "", lastRefreshTime: null } }),
        expected: null,
    },
    {
        name: "anonymous with an unreadable timestamp never matches",
        user: user({ metadata: { creationTime: "not a date", lastSignInTime: "", lastRefreshTime: null } }),
        expected: null,
    },
    { name: "an email makes it not anonymous", user: { ...anonymous(100), email: "a@example.com" }, expected: null },
    { name: "a phone number makes it not anonymous", user: { ...anonymous(100), phoneNumber: "+15555550100" }, expected: null },
    {
        name: "a provider makes it not anonymous",
        user: { ...anonymous(100), providerData: [{ providerId: "google.com" }] },
        expected: null,
    },
    {
        // Custom-token users look exactly like anonymous ones to the Admin SDK:
        // the README warns about it and points to PROTECT_CLAIM. Do not "fix" silently.
        name: "a custom-token user (no provider, no email, no phone) counts as anonymous",
        user: { ...anonymous(100), customClaims: { role: "member" } },
        expected: "anonymous",
    },
    { name: "anonymous rule off (0)", user: anonymous(1000), rules: { anonymousAfterDays: 0 }, expected: null },

    // Unverified: password provider, not verified, by creation date.
    { name: "password account never verified, created 15 days ago", user: password(15), expected: "unverified" },
    { name: "password account never verified, created exactly 14 days ago", user: password(14), expected: "unverified" },
    { name: "password account never verified, created 13 days ago", user: password(13), expected: null },
    { name: "verified password account", user: password(100, true), expected: null },
    { name: "password plus Google is never unverified", user: password(100, false, ["google.com"]), expected: null },
    { name: "password plus phone is never unverified", user: password(100, false, ["phone"]), expected: null },
    {
        name: "unverified email of a Google-only account is not this rule",
        user: { ...password(100), providerData: [{ providerId: "google.com" }] },
        expected: null,
    },
    {
        name: "unverified password account without creation time never matches",
        user: { ...password(100), metadata: { creationTime: "", lastSignInTime: ago(0), lastRefreshTime: null } },
        expected: null,
    },
    { name: "unverified rule off (0)", user: password(1000), rules: { unverifiedAfterDays: 0 }, expected: null },
    {
        name: "unverified is by creation date even when active today",
        user: password(20),
        expected: "unverified",
    },

    // Inactive: any account, by last activity.
    {
        name: "inactive Google account, last activity 100 days ago",
        user: user({
            email: "a@example.com",
            emailVerified: true,
            providerData: [{ providerId: "google.com" }],
            metadata: { creationTime: ago(500), lastSignInTime: ago(200), lastRefreshTime: ago(100) },
        }),
        rules: { inactiveAfterDays: 90 },
        expected: "inactive",
    },
    {
        name: "inactive at exactly 90 days",
        user: user({ email: "a@example.com", providerData: [{ providerId: "google.com" }], metadata: { lastRefreshTime: ago(90) } }),
        rules: { inactiveAfterDays: 90 },
        expected: "inactive",
    },
    {
        name: "active 89 days ago is kept",
        user: user({ email: "a@example.com", providerData: [{ providerId: "google.com" }], metadata: { lastRefreshTime: ago(89) } }),
        rules: { inactiveAfterDays: 90 },
        expected: null,
    },
    {
        name: "inactive rule off by default",
        user: user({ email: "a@example.com", providerData: [{ providerId: "google.com" }], metadata: { lastRefreshTime: ago(1000) } }),
        expected: null,
    },
    {
        name: "an old anonymous account is reported as anonymous, not inactive",
        user: anonymous(200),
        rules: { inactiveAfterDays: 90 },
        expected: "anonymous",
    },
    {
        name: "an old unverified account is reported as unverified, not inactive",
        user: { ...password(200), metadata: { creationTime: ago(200), lastSignInTime: ago(200), lastRefreshTime: ago(200) } },
        rules: { inactiveAfterDays: 90 },
        expected: "unverified",
    },
    {
        name: "anonymous rule off, inactive rule on: an old anonymous account is inactive",
        user: anonymous(200),
        rules: { anonymousAfterDays: 0, inactiveAfterDays: 90 },
        expected: "inactive",
    },

    // Never deleted.
    { name: "a disabled account is never deleted", user: { ...anonymous(1000), disabled: true }, expected: null },
    {
        name: "the protect claim with any value keeps it",
        user: { ...anonymous(1000), customClaims: { keep: false } },
        expected: null,
    },
    {
        name: "the protect claim set to null still keeps it",
        user: { ...anonymous(1000), customClaims: { keep: null } },
        expected: null,
    },
    {
        name: "another claim does not protect",
        user: { ...anonymous(1000), customClaims: { admin: true } },
        expected: "anonymous",
    },
    {
        name: "no protect claim configured",
        user: { ...anonymous(1000), customClaims: { keep: true } },
        rules: { protectClaim: "" },
        expected: "anonymous",
    },
    {
        name: "every rule off",
        user: anonymous(1000),
        rules: { anonymousAfterDays: 0, unverifiedAfterDays: 0, inactiveAfterDays: 0 },
        expected: null,
    },
];

describe("classify", () => {
    for (const row of rows) {
        it(row.name, () => {
            expect(classify(row.user, { ...RULES, ...row.rules }, NOW)).toBe(row.expected);
        });
    }
});

describe("validateRules", () => {
    it("accepts the defaults", () => {
        expect(() => validateRules(RULES)).not.toThrow();
    });
    for (const days of [1, 30, 89]) {
        it(`refuses INACTIVE_AFTER_DAYS ${days}`, () => {
            expect(() => validateRules({ ...RULES, inactiveAfterDays: days })).toThrow(/INACTIVE_AFTER_DAYS/);
        });
    }
    for (const days of [0, 90, 365]) {
        it(`accepts INACTIVE_AFTER_DAYS ${days}`, () => {
            expect(() => validateRules({ ...RULES, inactiveAfterDays: days })).not.toThrow();
        });
    }
    it("refuses a negative number of days", () => {
        expect(() => validateRules({ ...RULES, anonymousAfterDays: -1 })).toThrow(/ANONYMOUS_AFTER_DAYS/);
        expect(() => validateRules({ ...RULES, unverifiedAfterDays: -1 })).toThrow(/UNVERIFIED_AFTER_DAYS/);
    });
    it("refuses a fractional number of days", () => {
        expect(() => validateRules({ ...RULES, anonymousAfterDays: 1.5 })).toThrow(/ANONYMOUS_AFTER_DAYS/);
    });
});

describe("rulesEnabled", () => {
    it("is false when every rule is 0", () => {
        expect(rulesEnabled({ ...RULES, anonymousAfterDays: 0, unverifiedAfterDays: 0, inactiveAfterDays: 0 })).toBe(false);
    });
    it("is true when any rule is on", () => {
        expect(rulesEnabled({ ...RULES, anonymousAfterDays: 0, unverifiedAfterDays: 0, inactiveAfterDays: 90 })).toBe(true);
    });
});
