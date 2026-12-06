// Ported from mailchimp/Firebase functions/tests/removeUserFromList.test.js (0.5.4, commit
// a9d2887): jest to vitest, the setup lines replaced by ./harness.ts. The
// test bodies are unchanged.
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api, defaultConfig, errorWithStatus, mailchimp, testEnv } from "./harness.js";

describe("removeUserFromList", () => {
  const configureApi = (config) => {
    api.processConfig(config);
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterAll(() => {
    testEnv.cleanup();
  });

  it("should make no calls when email is not set", async () => {
    configureApi(defaultConfig);
    const wrapped = testEnv.wrap(api.removeUserFromList);

    const result = await wrapped({});

    expect(result).toBe(undefined);
    expect(mailchimp.lists.deleteListMember).toHaveBeenCalledTimes(0);
  });

  it("should delete user when email is given", async () => {
    configureApi(defaultConfig);
    const wrapped = testEnv.wrap(api.removeUserFromList);

    const testUser = {
      uid: "122",
      email: "test@example.com",
    };

    const result = await wrapped(testUser);

    expect(result).toBe(undefined);
    expect(mailchimp.lists.deleteListMember).toHaveBeenCalledTimes(1);
    expect(mailchimp.lists.deleteListMember).toHaveBeenCalledWith(
      "mailchimpAudienceId",
      "55502f40dc8b7c769880b10874abc9d0",
    );
  });

  it.each`
  retryAttempts
  ${0}
  ${2}
  `("should retry '$retryAttempts' times on operation error", async ({ retryAttempts }) => {
    configureApi({
      ...defaultConfig,
      mailchimpRetryAttempts: retryAttempts.toString(),
    });
    const wrapped = testEnv.wrap(api.removeUserFromList);
    mailchimp.lists.deleteListMember.mockImplementation(() => {
      throw errorWithStatus(404);
    });

    const testUser = {
      uid: "122",
      email: "test@example.com",
    };

    const result = await wrapped(testUser);

    expect(result).toBe(undefined);
    expect(mailchimp.lists.deleteListMember).toHaveBeenCalledTimes(retryAttempts + 1);
    expect(mailchimp.lists.deleteListMember).toHaveBeenCalledWith(
      "mailchimpAudienceId",
      "55502f40dc8b7c769880b10874abc9d0",
    );
  });
});
