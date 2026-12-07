// Ported from mailchimp/Firebase functions/tests/addUserToList.test.js (0.5.4, commit
// a9d2887): jest to vitest, the setup lines replaced by ./harness.ts. The
// test bodies are unchanged.
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api, defaultConfig, errorWithStatus, mailchimp, testEnv } from "./harness.js";

describe("addUserToList", () => {
  const configureApi = (config) => {
    api.processConfig(config);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mailchimp.lists.addListMember = vi.fn();
  });

  afterAll(() => {
    testEnv.cleanup();
  });

  it("should make no calls when email is not set", async () => {
    configureApi(defaultConfig);
    const wrapped = testEnv.wrap(api.addUserToList);

    const result = await wrapped({});

    expect(result).toBe(undefined);
    expect(mailchimp.lists.addListMember).toHaveBeenCalledTimes(0);
  });

  it("should post user when email is given", async () => {
    configureApi(defaultConfig);
    const wrapped = testEnv.wrap(api.addUserToList);

    const testUser = {
      uid: "122",
      email: "test@example.com",
    };

    mailchimp.lists.addListMember.mockReturnValue({
      id: "createdUserId",
    });

    const result = await wrapped(testUser);

    expect(result).toBe(undefined);
    expect(mailchimp.lists.addListMember).toHaveBeenCalledTimes(1);
    expect(mailchimp.lists.addListMember).toHaveBeenCalledWith(
      "mailchimpAudienceId",
      {
        email_address: "test@example.com",
        status: "mailchimpContactStatus",
      },
    );
  });
});
