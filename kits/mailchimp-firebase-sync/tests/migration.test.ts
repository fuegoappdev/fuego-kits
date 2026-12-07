// Port rule 7: the extension's params (tests/fixtures/extension.yaml, a copy
// of mailchimp-firebase-sync 0.5.4's) against the kit's deploy manifest.
// Every difference would be a setting Fuego's migration assistant cannot
// carry over from an installed extension.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { compareParams, type KitParam, readExtensionParams } from "../../_common/src/extension-params.js";

const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");

it("declares the extension's params, carried over unchanged", () => {
    const extension = readExtensionParams(read("./fixtures/extension.yaml"));
    const kit = (JSON.parse(read("./manifest.snapshot.json")) as { params: KitParam[] }).params;
    expect(extension.map((p) => p.param)).toEqual([
        "LOCATION",
        "MAILCHIMP_API_KEY",
        "MAILCHIMP_AUDIENCE_ID",
        "MAILCHIMP_RETRY_ATTEMPTS",
        "MAILCHIMP_CONTACT_STATUS",
        "MAILCHIMP_MEMBER_TAGS_WATCH_PATH",
        "MAILCHIMP_MEMBER_TAGS_CONFIG",
        "MAILCHIMP_MERGE_FIELDS_WATCH_PATH",
        "MAILCHIMP_MERGE_FIELDS_CONFIG",
        "MAILCHIMP_MEMBER_EVENTS_WATCH_PATH",
        "MAILCHIMP_MEMBER_EVENTS_CONFIG",
    ]);
    expect(
        compareParams(extension, kit, {
            notPorted: { LOCATION: "a migration turns it into the functions' region (FUNCTION_DEFAULT_REGION, setGlobalOptions)" },
            added: { DATABASE_REGION: "a 2nd gen Firestore trigger must run in a region allowed for the database; empty keeps the extension's placement" },
        }),
    ).toEqual([]);
});

it("MAILCHIMP_API_KEY stays a string param, so a migration carries its value over", () => {
    const kit = (JSON.parse(read("./manifest.snapshot.json")) as { params: KitParam[] }).params;
    expect(kit.find((p) => p.name === "MAILCHIMP_API_KEY")?.type).toBe("string");
});

it("keeps the extension's function names and triggers", () => {
    const { functions } = JSON.parse(read("./manifest.snapshot.json")) as { functions: unknown[] };
    const fs = (name: string, param: string) => ({
        name,
        trigger: "firestore",
        eventType: "google.cloud.firestore.document.v1.written",
        resource: `{{ params.${param} }}/{documentId}`,
    });
    expect(functions).toEqual([
        { name: "addUserToList", trigger: "auth", eventType: "google.firebase.auth.user.v2.created" },
        fs("memberEventsHandler", "MAILCHIMP_MEMBER_EVENTS_WATCH_PATH"),
        fs("memberTagsHandler", "MAILCHIMP_MEMBER_TAGS_WATCH_PATH"),
        fs("mergeFieldsHandler", "MAILCHIMP_MERGE_FIELDS_WATCH_PATH"),
        { name: "removeUserFromList", trigger: "auth", eventType: "google.firebase.auth.user.v2.deleted" },
    ]);
});
