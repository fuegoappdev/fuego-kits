// Behaviour the extension's own tests (tests/upstream/) leave out: the start
// at the first event (configuration errors, invalid JSON, the API key in the
// log), the subscriber hash, the contact status, the retries and their
// backoff, users without an email, Mailchimp's error shapes, and each
// handler's diff of before/after.
import { Timestamp } from "firebase-admin/firestore";
import { beforeEach, describe, expect, it, vi } from "vitest";

const logged = vi.hoisted(() => ({ lines: [] as Array<{ level: string; message: unknown; extra: unknown[] }> }));
vi.mock("firebase-functions/logger", () => {
    const at =
        (level: string) =>
        (message: unknown, ...extra: unknown[]) =>
            logged.lines.push({ level, message, extra });
    return { logger: { log: at("log"), info: at("info"), warn: at("warn"), error: at("error") } };
});

const { createApi, subscriberHasher, wait, convertTimestampToMailchimpDate } = await import("../src/lib.js");
const { maskApiKey } = await import("../src/logs.js");

const messages = () => logged.lines.map((l) => l.message);

const base = {
    location: "us-central1",
    mailchimpOAuthToken: "0123456789abcdef-us6",
    mailchimpAudienceId: "aud1",
    mailchimpContactStatus: "subscribed",
    mailchimpMemberTagsWatchPath: "registrations",
    mailchimpMemberTags: "{}",
    mailchimpMergeFieldWatchPath: "registrations",
    mailchimpMergeField: "{}",
    mailchimpMemberEventsWatchPath: "registrations",
    mailchimpMemberEvents: "{}",
    mailchimpRetryAttempts: "2",
};

function client() {
    return {
        setConfig: vi.fn(),
        lists: {
            addListMember: vi.fn(async () => ({ id: "mc1" })),
            deleteListMember: vi.fn(async () => ({})),
            updateListMemberTags: vi.fn(async () => ({})),
            setListMember: vi.fn(async () => ({})),
            createListMemberEvent: vi.fn(async () => ({})),
        },
    };
}

function start(config: Partial<typeof base> = {}) {
    const mailchimp = client();
    const waits: number[] = [];
    const api = createApi(mailchimp as never, { wait: async (attempt) => void waits.push(attempt) });
    api.init({ ...base, ...config });
    return { api, mailchimp, waits };
}

const doc = (data: Record<string, unknown> | undefined) => ({ data: () => data });
const change = (before: Record<string, unknown> | undefined, after: Record<string, unknown> | undefined) => ({ before: doc(before), after: doc(after) });
const httpError = (status: number, title?: string) => Object.assign(new Error(`HTTP ${status}`), { status, ...(title ? { title } : {}) });

beforeEach(() => {
    logged.lines.length = 0;
});

describe("start (index.js at module load)", () => {
    it("configures the client with the data center of the API key", () => {
        const { mailchimp } = start();
        expect(mailchimp.setConfig).toHaveBeenCalledWith({ apiKey: "0123456789abcdef-us6", server: "us6" });
    });

    it("logs the configuration with the API key masked", () => {
        start();
        const line = logged.lines.find((l) => l.message === "Initializing extension with configuration");
        expect(line?.extra[0]).toMatchObject({ mailchimpOAuthToken: "***-us6", mailchimpAudienceId: "aud1" });
        expect(JSON.stringify(logged.lines)).not.toContain("0123456789abcdef");
        expect(maskApiKey("nodash")).toBe("***");
        expect(maskApiKey("")).toBe("");
    });

    it("a key without a data center leaves every setting a raw string, as the extension did", async () => {
        const { api, mailchimp } = start({ mailchimpOAuthToken: "nodatacenter", mailchimpMemberTags: JSON.stringify({ memberTags: ["t"], subscriberEmail: "e" }) });
        expect(mailchimp.setConfig).not.toHaveBeenCalled();
        expect(logged.lines.some((l) => l.level === "error" && l.message === "Error when initializing extension")).toBe(true);
        expect(typeof api.config().mailchimpMemberTags).toBe("string");
        await api.memberTagsHandler(change(undefined, { e: "a@b.c", t: "x" }));
        expect(messages()).toContain("A property named 'memberTags' is required");
        expect(mailchimp.lists.updateListMemberTags).not.toHaveBeenCalled();
    });

    it("invalid JSON in a config is logged and leaves the settings raw strings", async () => {
        const { api, mailchimp } = start({ mailchimpMemberEvents: "{not json" });
        expect(logged.lines.some((l) => l.message === "Error when initializing extension")).toBe(true);
        await api.memberEventsHandler(change(undefined, { e: "a@b.c" }));
        expect(messages()).toContain("A property named 'memberEvents' is required");
        expect(mailchimp.lists.createListMemberEvent).not.toHaveBeenCalled();
    });

    it("a config that fails its schema is logged and the handler does nothing", async () => {
        const { api, mailchimp } = start({ mailchimpMergeField: JSON.stringify({ mergeFields: { a: 1 } }) });
        expect(messages().some((m) => String(m).startsWith("mailchimpMergeField syntax is invalid"))).toBe(true);
        await api.mergeFieldsHandler(change(undefined, { a: "x" }));
        expect(mailchimp.lists.setListMember).not.toHaveBeenCalled();
    });

    it('a watch path "N/A" turns the handler into a no-op', async () => {
        const { api, mailchimp } = start({ mailchimpMemberTagsWatchPath: "N/A", mailchimpMemberTags: JSON.stringify({ memberTags: ["t"], subscriberEmail: "e" }) });
        expect(messages().some((m) => String(m).includes("WatchPath property is N/A"))).toBe(true);
        await api.memberTagsHandler(change(undefined, { e: "a@b.c", t: "x" }));
        expect(mailchimp.lists.updateListMemberTags).not.toHaveBeenCalled();
    });
});

describe("subscriber hash", () => {
    it("is the MD5 of the lowercased email", () => {
        expect(subscriberHasher("Test@Example.COM")).toBe("55502f40dc8b7c769880b10874abc9d0");
        expect(subscriberHasher("test@example.com")).toBe("55502f40dc8b7c769880b10874abc9d0");
    });
});

describe("addUserToList", () => {
    it.each(["subscribed", "pending"])("adds the user with status %s", async (status) => {
        const { api, mailchimp } = start({ mailchimpContactStatus: status });
        await api.addUserToList({ uid: "u1", email: "a@b.c" });
        expect(mailchimp.lists.addListMember).toHaveBeenCalledWith("aud1", { email_address: "a@b.c", status });
        expect(messages()).toContain(`Added user: u1 with status '${status}' to Mailchimp audience: aud1 with Mailchimp ID: mc1`);
    });

    it("skips a user without an email", async () => {
        const { api, mailchimp } = start();
        await api.addUserToList({ uid: "anon" });
        expect(messages()).toContain("User does not have an email");
        expect(mailchimp.lists.addListMember).not.toHaveBeenCalled();
    });

    it("is never retried", async () => {
        const { api, mailchimp } = start();
        mailchimp.lists.addListMember.mockRejectedValue(httpError(404));
        await api.addUserToList({ uid: "u1", email: "a@b.c" });
        expect(mailchimp.lists.addListMember).toHaveBeenCalledTimes(1);
        expect(messages()).toContain("Error when adding user to Mailchimp audience");
    });

    it("an error titled Member Exists is logged as already in the audience", async () => {
        const { api, mailchimp } = start();
        mailchimp.lists.addListMember.mockRejectedValue(httpError(400, "Member Exists"));
        await api.addUserToList({ uid: "u1", email: "a@b.c" });
        expect(messages()).toContain("Attempted added user already in mailchimp audience");
    });

    it("the client's own 400 (a superagent error, title only in its response body) is logged as an error", async () => {
        // Upstream behaviour kept: the client rejects with the HTTP error,
        // which has no `title`, so "Member Exists" goes to errorAddUser.
        const { api, mailchimp } = start();
        mailchimp.lists.addListMember.mockRejectedValue(Object.assign(httpError(400), { response: { body: { title: "Member Exists" } } }));
        await api.addUserToList({ uid: "u1", email: "a@b.c" });
        expect(messages()).toContain("Error when adding user to Mailchimp audience");
    });
});

describe("removeUserFromList and the retries", () => {
    it("deletes the member by its hash", async () => {
        const { api, mailchimp } = start();
        await api.removeUserFromList({ uid: "u1", email: "Test@Example.com" });
        expect(mailchimp.lists.deleteListMember).toHaveBeenCalledWith("aud1", "55502f40dc8b7c769880b10874abc9d0");
    });

    it("skips a user without an email", async () => {
        const { api, mailchimp } = start();
        await api.removeUserFromList({ uid: "u1" });
        expect(mailchimp.lists.deleteListMember).not.toHaveBeenCalled();
    });

    it("retries a 404 MAILCHIMP_RETRY_ATTEMPTS times, waiting between attempts", async () => {
        const { api, mailchimp, waits } = start({ mailchimpRetryAttempts: "2" });
        mailchimp.lists.deleteListMember.mockRejectedValue(httpError(404));
        await api.removeUserFromList({ uid: "u1", email: "a@b.c" });
        expect(mailchimp.lists.deleteListMember).toHaveBeenCalledTimes(3);
        expect(waits).toEqual([1, 2]);
        expect(messages()).toContain("Attempt 2 failed. Max retries (2) reached, failing operation.");
        expect(messages()).toContain("Error when removing user from Mailchimp audience");
    });

    it("recovers when a later attempt succeeds", async () => {
        const { api, mailchimp } = start({ mailchimpRetryAttempts: "3" });
        mailchimp.lists.deleteListMember.mockRejectedValueOnce(httpError(404)).mockResolvedValueOnce({});
        await api.removeUserFromList({ uid: "u1", email: "a@b.c" });
        expect(messages()).toContain("Attempt 1 succeeded, operation recovered.");
        expect(messages()).toContain("Completed execution of extension");
    });

    it("does not retry an error other than 404", async () => {
        const { api, mailchimp } = start({ mailchimpRetryAttempts: "5" });
        mailchimp.lists.deleteListMember.mockRejectedValue(httpError(500));
        await api.removeUserFromList({ uid: "u1", email: "a@b.c" });
        expect(mailchimp.lists.deleteListMember).toHaveBeenCalledTimes(1);
    });

    it("with 0 retries suggests setting MAILCHIMP_RETRY_ATTEMPTS", async () => {
        const { api, mailchimp } = start({ mailchimpRetryAttempts: "0" });
        mailchimp.lists.deleteListMember.mockRejectedValue(httpError(404));
        await api.removeUserFromList({ uid: "u1", email: "a@b.c" });
        expect(messages().some((m) => String(m).includes("please set the MAILCHIMP_RETRY_ATTEMPTS configuration value"))).toBe(true);
    });

    it("an error titled Method Not Allowed is logged as not in the audience", async () => {
        const { api, mailchimp } = start();
        mailchimp.lists.deleteListMember.mockRejectedValue(httpError(405, "Method Not Allowed"));
        await api.removeUserFromList({ uid: "u1", email: "a@b.c" });
        expect(messages()).toContain(
            "Attempted removal failed, member deletion not allowed. Probably because member has already been removed from audience",
        );
    });

    it("wait() backs off exponentially, between 1 and 2 seconds", async () => {
        vi.useFakeTimers();
        try {
            for (const attempt of [1, 2, 5]) {
                let done = false;
                void wait(attempt).then(() => (done = true));
                await vi.advanceTimersByTimeAsync(999);
                expect(done).toBe(false);
                await vi.advanceTimersByTimeAsync(1001);
                expect(done).toBe(true);
            }
        } finally {
            vi.useRealTimers();
        }
    });
});

describe("memberTagsHandler diff", () => {
    const config = { mailchimpMemberTags: JSON.stringify({ memberTags: ["tags", { documentPath: "meta.tags[*].value" }], subscriberEmail: "email" }) };

    it("sends removed tags inactive and new tags active, by the before email", async () => {
        const { api, mailchimp } = start(config);
        await api.memberTagsHandler(
            change({ email: "Old@x.com", tags: ["a", "b"], meta: { tags: [{ value: "m1" }] } }, { email: "new@x.com", tags: ["b", "c"], meta: { tags: [{ value: "m2" }] } }),
        );
        expect(mailchimp.lists.updateListMemberTags).toHaveBeenCalledWith("aud1", subscriberHasher("old@x.com"), {
            tags: [
                { name: "a", status: "inactive" },
                { name: "m1", status: "inactive" },
                { name: "c", status: "active" },
                { name: "m2", status: "active" },
            ],
        });
    });

    it("sends nothing when the tags did not change", async () => {
        const { api, mailchimp } = start(config);
        await api.memberTagsHandler(change({ email: "a@x.com", tags: ["a"] }, { email: "a@x.com", tags: ["a"], other: 1 }));
        expect(mailchimp.lists.updateListMemberTags).not.toHaveBeenCalled();
    });

    it("a deleted document deactivates its tags", async () => {
        const { api, mailchimp } = start(config);
        await api.memberTagsHandler(change({ email: "a@x.com", tags: ["a"] }, undefined));
        expect(mailchimp.lists.updateListMemberTags).toHaveBeenCalledWith("aud1", subscriberHasher("a@x.com"), { tags: [{ name: "a", status: "inactive" }] });
    });
});

describe("mergeFieldsHandler diff", () => {
    const config = {
        mailchimpMergeField: JSON.stringify({
            mergeFields: {
                first: "FNAME",
                "address.line1": { mailchimpFieldName: "ADDRESS.addr1" },
                "address.city": { mailchimpFieldName: "ADDRESS.city", when: "always" },
                born: { mailchimpFieldName: "BIRTHDAY", typeConversion: "timestampToDate" },
                age: { mailchimpFieldName: "AGE", typeConversion: "stringToNumber" },
            },
            statusField: { documentPath: "optIn", statusFormat: "boolean" },
            subscriberEmail: "email",
        }),
    };

    it("sends changed fields, nested names as objects, always-fields and conversions", async () => {
        const { api, mailchimp } = start(config);
        await api.mergeFieldsHandler(
            change(
                { email: "a@x.com", first: "Ann", address: { line1: "1 Road", city: "Rome" }, optIn: false },
                { email: "a@x.com", first: "Ann", address: { line1: "2 Road", city: "Rome" }, born: Timestamp.fromDate(new Date("2001-02-03T23:30:00Z")), age: "42", optIn: true },
            ),
        );
        expect(mailchimp.lists.setListMember).toHaveBeenCalledWith("aud1", subscriberHasher("a@x.com"), {
            email_address: "a@x.com",
            status: "subscribed",
            status_if_new: "subscribed",
            merge_fields: { ADDRESS: { addr1: "2 Road", city: "Rome" }, BIRTHDAY: "2001-02-03", AGE: 42 },
        });
    });

    it("a number that does not convert is logged and nothing is sent", async () => {
        const { api, mailchimp } = start(config);
        await api.mergeFieldsHandler(change({ email: "a@x.com", optIn: true }, { email: "a@x.com", age: "old", optIn: true }));
        expect(mailchimp.lists.setListMember).not.toHaveBeenCalled();
        expect(logged.lines.some((l) => l.message instanceof Error)).toBe(true);
    });

    it("converts a Timestamp to YYYY-MM-DD in UTC, and refuses anything else", () => {
        expect(convertTimestampToMailchimpDate(new Timestamp(1692572400, 0))).toBe("2023-08-20");
        expect(() => convertTimestampToMailchimpDate("2023-08-20")).toThrow("is not a Timestamp");
    });
});

describe("memberEventsHandler diff", () => {
    const config = { mailchimpMemberEvents: JSON.stringify({ memberEvents: ["activity"], subscriberEmail: "email" }) };

    it("sends only the events added by the write, one call each", async () => {
        const { api, mailchimp } = start(config);
        await api.memberEventsHandler(change({ email: "a@x.com", activity: ["signed_up"] }, { email: "a@x.com", activity: ["signed_up", "paid", "shared"] }));
        expect(mailchimp.lists.createListMemberEvent.mock.calls).toEqual([
            ["aud1", subscriberHasher("a@x.com"), { name: "paid" }],
            ["aud1", subscriberHasher("a@x.com"), { name: "shared" }],
        ]);
    });

    it("a removed event sends nothing", async () => {
        const { api, mailchimp } = start(config);
        await api.memberEventsHandler(change({ email: "a@x.com", activity: ["a", "b"] }, { email: "a@x.com", activity: ["a"] }));
        expect(mailchimp.lists.createListMemberEvent).not.toHaveBeenCalled();
    });
});
