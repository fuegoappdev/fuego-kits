/*
 * Copyright 2019 Google LLC
 * Modified by Fuego, 2026: the params of extension.yaml as firebase-functions
 * params (config.js read process.env at module load), read inside the
 * handlers instead of at module load.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *    https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// The params of the extension's extension.yaml (0.5.4): same names, labels,
// descriptions, defaults and validation. tests/migration.test.ts checks them
// against a copy of extension.yaml. LOCATION is not declared: a migration
// turns it into the functions' region. MAILCHIMP_API_KEY stays a string param,
// as in the extension (not a secret), so a migration carries its value over.
// The JSON configs stay strings, parsed on the first event (lib.ts).
import { defineString, select } from "firebase-functions/params";

export const MAILCHIMP_API_KEY = defineString("MAILCHIMP_API_KEY", {
    label: "Mailchimp OAuth Token",
    description: "To obtain a Mailchimp OAuth Token, click [here](https://firebase.mailchimp.com/index.html).",
    input: { text: { example: "a1b2c3d4e5f6g7" } },
});

export const MAILCHIMP_AUDIENCE_ID = defineString("MAILCHIMP_AUDIENCE_ID", {
    label: "Audience ID",
    description: "What is the Mailchimp Audience ID to which you want to subscribe new users? To find your Audience ID: visit https://admin.mailchimp.com/lists, click on the desired audience or create a new audience, then select **Settings**. Look for **Audience ID** (for example, `27735fc60a`).",
    input: { text: { example: "1ab2345c67" } },
});

export const MAILCHIMP_RETRY_ATTEMPTS = defineString("MAILCHIMP_RETRY_ATTEMPTS", {
    label: "Mailchimp Retry Attempts",
    description: "The number of attempts to retry operation against Mailchimp.  Race conditions can occur between user creation events and user update events, and this allows the extension to retry operations that failed transiently.  Currently this is limited to 404 responses for removeUserFromList, memberTagsHandler, mergeFieldsHandler and memberEventsHandler calls.",
    default: "2",
    input: { text: { validationRegex: /^[0-9]$/, validationErrorMessage: "The number of attempts must be an integer value between 0 and 9." } },
});

export const MAILCHIMP_CONTACT_STATUS = defineString("MAILCHIMP_CONTACT_STATUS", {
    label: "Contact status",
    description: "When the extension adds a new user to the Mailchimp audience, what is their initial status? This value can be `subscribed` or `pending`. `subscribed` means the user can receive campaigns; `pending` means the user still needs to opt-in to receive campaigns.",
    default: "subscribed",
    input: select({ "Subscribed": "subscribed", "Pending": "pending" }),
});

export const MAILCHIMP_MEMBER_TAGS_WATCH_PATH = defineString("MAILCHIMP_MEMBER_TAGS_WATCH_PATH", {
    label: "Firebase Member Tags Watch Path",
    description: "The Firestore collection to watch for member tag changes",
    default: "_unused_",
    input: { text: { example: "registrations" } },
});

export const MAILCHIMP_MEMBER_TAGS_CONFIG = defineString("MAILCHIMP_MEMBER_TAGS_CONFIG", {
    label: "Firebase Member Tags Config",
    description: "Provide a configuration mapping in JSON format indicating which Firestore event(s) to listen for and associate as Mailchimp member tags.\n\nRequired Fields:\n1) `memberTags` - The Firestore document fields(s) to retrieve data from and classify as subscriber tags in Mailchimp. Acceptable data types include:\n    \n    - `Array<String>` - The extension will lookup the values in the provided fields and update the subscriber's member tags with the respective data values. The format of each string can be any valid [JMES Path query](https://jmespath.org/). e.g. [\"primaryTags\", \"additionalTags\", \"tags.primary\"]\n\n    - `Array<Object>` - An extended object configuration is supported with the following fields:\n        - `documentPath` - (required) The path to the field in the document containing tag/s, as a string. The format can be any valid [JMES Path query](https://jmespath.org/). e.g. \"primaryTags\", \"tags.primary\".\n\n2) `subscriberEmail` - The Firestore document field capturing the user email as is recognized by Mailchimp\n\nConfiguration Example:\n```json\n{\n  \"memberTags\": [\"domainKnowledge\", \"jobTitle\"],\n  \"subscriberEmail\": \"emailAddress\"\n}\n```\n\nOr via equivalent extended syntax:\n```json\n{\n  \"memberTags\": [{ \"documentPath\": \"domainKnowledge\" }, { \"documentPath\": \"jobTitle\" }],\n  \"subscriberEmail\": \"emailAddress\"\n} \n```\nBased on the sample configuration, if the following Firestore document is provided:\n```json\n{\n  \"firstName\": \"..\",\n  \"lastName\": \"..\",\n  \"phoneNumber\": \"..\",\n  \"courseName\": \"..\",\n  \"emailAddress\": \"..\", // The config property 'subscriberEmail' maps to this document field\n  \"jobTitle\": \"..\", // The config property 'memberTags' maps to this document field\n  \"domainKnowledge\": \"..\", // The config property 'memberTags' maps to this document field\n  \"activity\": []\n} \n```\nAny data associated with the mapped fields (i.e. `domainKnowledge` and `jobTitle`) will be considered Member Tags and the Mailchimp user's profile will be updated accordingly.\nFor complex documents such as:\n```json\n{\n  \"emailAddress\": \"..\", // The config property 'subscriberEmail' maps to this document field\n  \"meta\": {\n    \"tags\": [{\n      \"label\": \"Red\",\n      \"value\": \"red\"\n    },{\n      \"label\": \"Team 1\",\n      \"value\": \"team1\"\n    }]\n  }\n} \n```\nA configuration of the following will allow for the tag values of \"red\", \"team1\" to be sent to Mailchimp:\n```json\n{\n  \"memberTags\": [{ \"documentPath\": \"meta.tags[*].value\" }],\n  \"subscriberEmail\": \"emailAddress\"\n} \n```\nNOTE: To disable this cloud function listener, provide an empty JSON config `{}`.",
    default: "{}",
});

export const MAILCHIMP_MERGE_FIELDS_WATCH_PATH = defineString("MAILCHIMP_MERGE_FIELDS_WATCH_PATH", {
    label: "Firebase Merge Fields Watch Path",
    description: "The Firestore collection to watch for merge field changes",
    default: "_unused_",
    input: { text: { example: "registrations" } },
});

export const MAILCHIMP_MERGE_FIELDS_CONFIG = defineString("MAILCHIMP_MERGE_FIELDS_CONFIG", {
    label: "Firebase Merge Fields Config",
    description: "Provide a configuration mapping in JSON format indicating which Firestore event(s) to listen for and associate as Mailchimp merge fields.\n\nRequired Fields:\n1) `mergeFields` - JSON mapping representing the Firestore document fields to associate with Mailchimp Merge Fields. The key format can be any valid [JMES Path query](https://jmespath.org/) as a string. The value must be the name of a Mailchimp Merge Field as a string, or an object with the following properties:\n\n    - `mailchimpFieldName` - (required) The name of the Mailchimp Merge Field to map to, e.g. \"FNAME\". Paths are allowed, e.g. \"ADDRESS.addr1\" will map to an \"ADDRESS\" object.\n\n    - `typeConversion` - (optional) Whether to apply a type conversion to the value found at documentPath. Valid options: \n        \n        - `none`: no conversion is applied.\n\n        - `timestampToDate`: Converts from a [Firebase Timestamp](https://firebase.google.com/docs/reference/android/com/google/firebase/Timestamp) to YYYY-MM-DD format (UTC).\n        \n        - `stringToNumber`: Converts to a number.\n\n    - `when` - (optional) When to send the value of the field to Mailchimp. Options are \"always\" (which will send the value of this field on _any_ change to the document, not just this field) or \"changed\". Default is \"changed\".\n\n2) `statusField` - An optional configuration setting for syncing the users mailchimp status. Properties are:\n\n    - `documentPath` - (required) The path to the field in the document containing the users status, as a string. The format can be any valid [JMES Path query](https://jmespath.org/). e.g. \"status\", \"meta.status\".\n\n    - `statusFormat` - (optional) Indicates the format that the status field is. The options are:\n        - `\"string\"` - The default, this will sync the value from the status field as is, with no modification.\n        - `\"boolean\"` - This will check if the value is truthy (e.g. true, 1, \"subscribed\"), and if so will resolve the status to \"subscribed\", otherwise it will resolve to \"unsubscribed\".\n\n3) `subscriberEmail` - The Firestore document field capturing the user email as is recognized by Mailchimp\n\nConfiguration Example:\n```json\n{\n  \"mergeFields\": {\n    \"firstName\": \"FNAME\",\n    \"lastName\": \"LNAME\",\n    \"phoneNumber\": \"PHONE\"\n  },\n  \"subscriberEmail\": \"emailAddress\"\n}\n```\nOr via equivalent extended syntax:\n```json\n{\n  \"mergeFields\": {\n    \"firstName\": { \"mailchimpFieldName\": \"FNAME\" },\n    \"lastName\":{ \"mailchimpFieldName\": \"LNAME\" },\n    \"phoneNumber\": { \"mailchimpFieldName\": \"PHONE\", \"when\": \"changed\" }\n  },\n  \"subscriberEmail\": \"emailAddress\"\n} \n```\n\nBased on the sample configuration, if the following Firestore document is provided:\n```json\n{\n  \"firstName\": \"..\", // The config property FNAME maps to this document field\n  \"lastName\": \"..\", // The config property LNAME maps to this document field\n  \"phoneNumber\": \"..\", // The config property PHONE maps to this document field\n  \"emailAddress\": \"..\", // The config property \"subscriberEmail\" maps to this document field\n  \"jobTitle\": \"..\", \n  \"domainKnowledge\": \"..\",\n  \"activity\": []\n} \n```\n\nAny data associated with the mapped fields (i.e. firstName, lastName, phoneNumber) will be considered Merge Fields and the Mailchimp user's profile will be updated accordingly.\nIf there is a requirement to always send the firstName and lastName values, the `\"when\": \"always\"` configuration option can be set on those fields, like so:\n```json\n{\n  \"mergeFields\": {\n    \"firstName\": { \"mailchimpFieldName\": \"FNAME\", \"when\": \"always\" },\n    \"lastName\":{ \"mailchimpFieldName\": \"LNAME\", \"when\": \"always\" },\n    \"phoneNumber\": { \"mailchimpFieldName\": \"PHONE\", \"when\": \"changed\" }\n  },\n  \"subscriberEmail\": \"emailAddress\"\n} \n```\nThis can be handy if Firebase needs to remain the source or truth or if the extension has been installed after data is already in the collection and there is a data migration period.\nIf the users status is also captured in the Firestore document, the status can be updated in Mailchimp by using the following configuration:\n```json\n{\n  \"statusField\": {\n    \"documentPath\": \"meta.status\",\n    \"statusFormat\": \"string\",\n  },\n  \"subscriberEmail\": \"emailAddress\"\n} \n```\nThis can be as well, or instead of, the `mergeFields` configuration property being set.\nNOTE: To disable this cloud function listener, provide an empty JSON config `{}`.",
    default: "{}",
});

export const MAILCHIMP_MEMBER_EVENTS_WATCH_PATH = defineString("MAILCHIMP_MEMBER_EVENTS_WATCH_PATH", {
    label: "Firebase Member Events Watch Path",
    description: "The Firestore collection to watch for member event changes",
    default: "_unused_",
    input: { text: { example: "registrations" } },
});

export const MAILCHIMP_MEMBER_EVENTS_CONFIG = defineString("MAILCHIMP_MEMBER_EVENTS_CONFIG", {
    label: "Firebase Member Events Config",
    description: "Provide a configuration mapping in JSON format indicating which Firestore event(s) to listen for and associate as Mailchimp merge events.\n\nRequired Fields:\n1) `memberEvents` - The Firestore document fields(s) to retrieve data from and classify as member events in Mailchimp. Acceptable data types include:\n\n  - `Array<String>` - The extension will lookup the values (mailchimp event names) in the provided fields and post those events to Mailchimp on the subscriber's activity feed. The format can be any valid [JMES Path query](https://jmespath.org/). e.g. [\"events\", \"meta.events\"]\n\n  - `Array<Object>` - An extended object configuration is supported with the following fields:\n      - `documentPath` - (required) The path to the field in the document containing events. The format can be any valid [JMES Path query](https://jmespath.org/). e.g. \"events\", \"meta.events\".\n\n2) `subscriberEmail` - The Firestore document field capturing the user email as is recognized by Mailchimp\n\nConfiguration Example:\n```json\n{\n  \"memberEvents\": [\n    \"activity\"\n  ],\n  \"subscriberEmail\": \"emailAddress\"\n} \n```\nOr via equivalent extended syntax:\n```json\n{\n  \"memberEvents\": [{ \"documentPath\": \"activity\" }],\n  \"subscriberEmail\": \"emailAddress\"\n} \n```\nBased on the sample configuration, if the following Firestore document is provided:\n```json\n{\n  \"firstName\": \"..\",\n  \"lastName\": \"..\",\n  \"phoneNumber\": \"..\",\n  \"courseName\": \"..\",\n  \"jobTitle\": \"..\", \n  \"domainKnowledge\": \"..\",\n  \"emailAddress\": \"..\", // The config property \"subscriberEmail\" maps to this document field\n  \"activity\": [\"send_welcome_email\"] // The config property \"memberTags\" maps to this document field\n} \n```\nAny data associated with the mapped fields (i.e. `activity`) will be considered events and the Mailchimp user's profile will be updated accordingly.\nFor complex documents such as:\n```json\n{\n  \"emailAddress\": \"..\", // The config property 'subscriberEmail' maps to this document field\n  \"meta\": {\n    \"events\": [{\n      \"title\": \"Registered\",\n      \"date\": \"2021-10-08T00:00:00Z\"\n    },{\n      \"title\": \"Invited Friend\",\n      \"date\": \"2021-10-09T00:00:00Z\"\n    }]\n  }\n} \n```\nA configuration of the following will allow for the events of \"Registered\", \"Invited Friend\" to be sent to Mailchimp:\n```json\n{\n  \"memberEvents\": [{ \"documentPath\": \"meta.events[*].title\" }],\n  \"subscriberEmail\": \"emailAddress\"\n} \n```\nNOTE: To disable this cloud function listener, provide an empty JSON config `{}`.",
    default: "{}",
});

// Added by the kit (the extension has no such param): a 2nd gen Firestore
// trigger must run in a region allowed for the database's location, which a
// 1st gen function did not need. Empty (the default) keeps the extension's
// placement: the functions' region (the extension's LOCATION after a
// migration, us-central1 otherwise). A text param, not a select, because the
// empty value must be accepted. See regionOption() in src/index.ts.
export const DATABASE_REGION = defineString("DATABASE_REGION", {
    label: "Firestore Instance Location",
    description:
        "Where is the (default) Firestore database located? Leave empty to deploy the functions in the region chosen for them (the extension's location after a migration). Set it (for example nam5, eur3 or europe-west1) when a deploy fails because the Firestore triggers must run in a region allowed for the database's location. You can check your current database location at [https://console.cloud.google.com/firestore/databases](https://console.cloud.google.com/firestore/databases).",
    default: "",
    input: { text: { example: "nam5" } },
});

/** The extension's config object (config.js), same keys. */
export interface Config {
    location: string | undefined;
    mailchimpOAuthToken: string;
    mailchimpAudienceId: string;
    mailchimpContactStatus: string;
    mailchimpMemberTagsWatchPath: string;
    mailchimpMemberTags: string;
    mailchimpMergeFieldWatchPath: string;
    mailchimpMergeField: string;
    mailchimpMemberEventsWatchPath: string;
    mailchimpMemberEvents: string;
    mailchimpRetryAttempts: string;
}

/**
 * The configuration of the running instance, as config.js built it. Call it
 * inside a handler. The extension read LOCATION, which the Extensions
 * platform set; a kit has no such variable, so the function's own region
 * stands in for it.
 */
export function configFromParams(env: NodeJS.ProcessEnv = process.env): Config {
    return {
        location: env.LOCATION ?? env.FUNCTION_REGION,
        mailchimpOAuthToken: MAILCHIMP_API_KEY.value(),
        mailchimpAudienceId: MAILCHIMP_AUDIENCE_ID.value(),
        mailchimpContactStatus: MAILCHIMP_CONTACT_STATUS.value(),
        mailchimpMemberTagsWatchPath: MAILCHIMP_MEMBER_TAGS_WATCH_PATH.value(),
        mailchimpMemberTags: MAILCHIMP_MEMBER_TAGS_CONFIG.value(),
        mailchimpMergeFieldWatchPath: MAILCHIMP_MERGE_FIELDS_WATCH_PATH.value(),
        mailchimpMergeField: MAILCHIMP_MERGE_FIELDS_CONFIG.value(),
        mailchimpMemberEventsWatchPath: MAILCHIMP_MEMBER_EVENTS_WATCH_PATH.value(),
        mailchimpMemberEvents: MAILCHIMP_MEMBER_EVENTS_CONFIG.value(),
        mailchimpRetryAttempts: MAILCHIMP_RETRY_ATTEMPTS.value(),
    };
}
