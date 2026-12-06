// What the extension's jest tests got from their setup, for the ported files
// in this folder: the mocked Mailchimp client (functions/tests/__mocks__),
// the default configuration (functions/tests/utils.js), the extension's
// functions started from that configuration as index.js did at module load,
// and a `testEnv.wrap` that calls a handler with what firebase-functions-test
// passed it (the user, or the Change). One difference: the backoff between
// retries is skipped here (tests/lib.test.ts covers wait()).
import { vi } from "vitest";
import { createApi } from "../../src/lib.js";

export const mailchimp = {
    setConfig: vi.fn(),
    lists: {
        addListMember: vi.fn(),
        createListMemberEvent: vi.fn(),
        updateListMemberTags: vi.fn(),
        setListMember: vi.fn(),
        deleteListMember: vi.fn(),
    },
};

// default configuration for testing
export const defaultConfig = {
    location: "location",
    mailchimpOAuthToken: "mailchimpOAuthToken-us9",
    mailchimpAudienceId: "mailchimpAudienceId",
    mailchimpContactStatus: "mailchimpContactStatus",
    mailchimpMemberTagsWatchPath: "_unused_",
    mailchimpMemberTags: "{}",
    mailchimpMergeFieldWatchPath: "_unused_",
    mailchimpMergeField: "{}",
    mailchimpMemberEventsWatchPath: "_unused_",
    mailchimpMemberEvents: "{}",
    mailchimpRetryAttempts: "0",
};

export const errorWithStatus = (status: number) => {
    const err = new Error() as Error & { status: number };
    err.status = status;
    return err;
};

export const api = createApi(mailchimp as never, { wait: async () => undefined });
api.init(defaultConfig);

export const testEnv = {
    wrap:
        <T>(fn: (arg: T) => Promise<void>) =>
        (arg: T) =>
            fn(arg),
    cleanup: () => undefined,
};
