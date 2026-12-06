/*
 * Copyright 2019 Google LLC
 * Modified by Fuego, 2026: TypeScript. The handlers of index.js, unchanged in
 * behaviour, inside createApi(), which takes the Mailchimp client and the
 * configuration so the kit can start them on the first event (index.ts). The
 * Firestore handlers take the event's Change (before/after snapshots) and the
 * Auth handlers the user, as the 1st gen triggers passed them. Timestamp comes
 * from firebase-admin/firestore. The client's base URL can be replaced for the
 * emulator test only (index.ts).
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

// The upstream file (functions/index.js) carried no header; the header is the
// one of the repository's other sources (Apache-2.0, see NOTICE).
import assert from "node:assert";
import crypto from "node:crypto";
import { Timestamp } from "firebase-admin/firestore";
import { logger } from "firebase-functions/logger";
import jmespath from "jmespath";
import _ from "lodash";
import * as logs from "./logs.js";
import * as validation from "./validation.js";

/** The part of @mailchimp/mailchimp_marketing the handlers use. */
export interface MailchimpClient {
    setConfig(config: { apiKey: string; server: string }): void;
    lists: {
        addListMember(listId: string, body: object): Promise<{ id: string }>;
        deleteListMember(listId: string, subscriberHash: string): Promise<unknown>;
        updateListMemberTags(listId: string, subscriberHash: string, body: object): Promise<unknown>;
        setListMember(listId: string, subscriberHash: string, body: object): Promise<unknown>;
        createListMemberEvent(listId: string, subscriberHash: string, body: object): Promise<unknown>;
    };
}

/** A user as the Auth events carry it (the fields the handlers read). */
export interface AuthUser {
    uid?: string;
    email?: string;
}

/** A Firestore document snapshot, as far as the handlers read it. */
export interface Snapshot {
    data(): Record<string, unknown> | undefined;
}

/** The before/after pair of a Firestore write. */
export interface Change {
    before?: Snapshot;
    after?: Snapshot;
}

type AnyConfig = Record<string, any>;

const CONFIG_PARAMS = Object.freeze({
    mailchimpMemberTags: validation.validateTagConfig,
    mailchimpMergeField: validation.validateMergeFieldsConfig,
    mailchimpMemberEvents: validation.validateEventsConfig,
}) as Record<string, (value: unknown) => { valid: boolean; errors: Array<{ message: string }> }>;

/**
 * MD5 hashes the email address, for use as the mailchimp identifier
 * @param {string} email
 * @returns {string} The MD5 Hash
 */
export function subscriberHasher(email: string): string {
    return crypto.createHash("md5").update(email.toLowerCase()).digest("hex");
}

/**
 * Extracts the subscriber email from a document, based on a string path.
 *  Uses lodash's "get" function.
 */
function getSubscriberEmail(prevDoc: unknown, newDoc: unknown, emailPath: string): string {
    return _.get(prevDoc, emailPath, false) || _.get(newDoc, emailPath);
}

/**
 * Uses JMESPath to retrieve a value from a document.
 */
function resolveValueFromDocumentPath(doc: unknown, documentPathOrConfig: string | { documentPath: string }, defaultValue: unknown = undefined): unknown {
    const documentSelector = _.isObject(documentPathOrConfig) ? documentPathOrConfig.documentPath : documentPathOrConfig;
    return jmespath.search(doc as never, documentSelector) ?? defaultValue;
}

/**
 * Determines a period to wait, based on an exponential backoff function.
 */
export async function wait(attempt: number): Promise<void> {
    const random = Math.random() + 1;
    const factor = 2;
    const minTimeout = 500;
    const maxTimeout = 2000;
    const time = Math.min(random * minTimeout * factor ** attempt, maxTimeout);
    return new Promise((resolve) => setTimeout(resolve, time));
}

/**
 * Converts a Firestore Timestamp type to YYYY-MM-DD format
 */
export function convertTimestampToMailchimpDate(timestamp: unknown): string {
    assert(timestamp instanceof Timestamp, `Value ${timestamp} is not a Timestamp`);
    const timestampDate = timestamp.toDate();
    const padNumber = (number: number) => _.padStart(String(number), 2, "0");
    return `${timestampDate.getUTCFullYear()}-${padNumber(timestampDate.getUTCMonth() + 1)}-${padNumber(timestampDate.getUTCDate())}`;
}

function errorFilterFor404(err: any): boolean {
    return err?.status === 404;
}

/**
 * The extension's functions over one Mailchimp client. init() is what
 * index.js did at module load: log the configuration, configure the client
 * from the API key's data center, then parse the JSON configs; a failure is
 * logged and leaves the configuration as raw strings, as it did.
 */
export function createApi(mailchimp: MailchimpClient, options: { wait?: (attempt: number) => Promise<void> } = {}) {
    const pause = options.wait ?? wait;
    let config: AnyConfig = {};

    function processConfig(configInput: AnyConfig): void {
        // extension.yaml receives serialized JSON inputs representing configuration settings
        //  for merge fields, tags, and custom events. the following code deserialized the JSON
        //  inputs and builds a configuration object with each custom setting path
        //  (tags, merge fields, custom events) at the root.
        config = Object.entries(configInput).reduce((acc: AnyConfig, [key, value]) => {
            const logError = (message: string) => {
                logger.log(message, key, value);
                return acc;
            };
            if (configInput[key] && Object.keys(CONFIG_PARAMS).includes(key)) {
                const parsedConfig = JSON.parse(configInput[key]);
                if (!configInput[`${key}WatchPath`]) {
                    // Firebase functions must listen to a document path
                    // As such, a specific id (users/marie) or wildcard path (users/{userId}) must be specified
                    // https://firebase.google.com/docs/firestore/extend-with-functions#wildcards-parameters
                    return logError(`${key}WatchPath config property is undefined. Please ensure a proper watch path param has been provided.`);
                }
                if (configInput[`${key}WatchPath`] === "N/A") {
                    // The Firebase platform requires a watch path to be provided conforming to a
                    //  regular expression string/string. However, given this Mailchimp extension
                    //  represents a suite of features, it's possible a user will not utilize all of them
                    // As such, when a watch path of "N/A" is provided as input, it serves as an indicator
                    //  to skip this feature and treat the function as NO-OP.
                    return logError(`${key}WatchPath property is N/A. Setting ${configInput[key]} cloud function as NO-OP.`);
                }

                if (_.isEmpty(parsedConfig)) {
                    return logError(`${key} configuration not provided.`);
                }

                const validator = CONFIG_PARAMS[key]!;
                const validationResult = validator(parsedConfig);
                if (!validationResult.valid) {
                    return logError(`${key} syntax is invalid: \n${validationResult.errors.map((e) => e.message).join(",\n")}`);
                }

                // persist the deserialized JSON
                acc[key] = parsedConfig;
            } else {
                // persist the string value as-is (location, oAuth Token, AudienceId, Contact Status, etc.)
                acc[key] = value;
            }
            return acc;
        }, {});
    }

    function init(rawConfig: AnyConfig): void {
        config = rawConfig;
        logs.init(config);
        try {
            // Configure mailchimp api client
            // The datacenter id is appended to the API key in the form key-dc;
            // if your API key is 0123456789abcdef0123456789abcde-us6, then the data center subdomain is us6
            // See https://mailchimp.com/developer/marketing/guides/quick-start/
            // See https://github.com/mailchimp/mailchimp-marketing-node/
            // See https://mailchimp.com/developer/marketing/guides/access-user-data-oauth-2/
            const apiKey = config.mailchimpOAuthToken;

            const apiKeyParts = apiKey.split("-");

            if (apiKeyParts.length === 2) {
                const server = apiKeyParts.pop();
                mailchimp.setConfig({
                    apiKey,
                    server,
                });
            } else {
                throw new Error("Unable to set Mailchimp configuration");
            }

            processConfig(config);
        } catch (err) {
            logs.initError(err);
        }
    }

    /**
     * Attempts the provided function
     * @param fn The function to try with retries
     * @param errorFilter Return true to retry this error (optional).
     *  Default is to retry all errors.
     * @returns The response of the function or the first error thrown.
     */
    async function retry<T>(fn: () => Promise<T>, errorFilter?: (err: unknown) => boolean): Promise<T> {
        let attempt = 0;
        let firstError: unknown = null;
        const retries = Math.max(0, parseInt(config.mailchimpRetryAttempts || "0", 10));
        do {
            try {
                const result = await fn();
                if (attempt !== 0) {
                    logs.subsequentAttemptRecovered(attempt);
                }
                return result;
            } catch (err) {
                if (errorFilter && !errorFilter(err)) {
                    throw err;
                }

                if (!firstError) firstError = err;
                logs.attemptFailed(attempt, retries);
                attempt += 1;
                if (attempt <= retries) {
                    await pause(attempt);
                }
            }
        } while (attempt <= retries);

        throw firstError;
    }

    async function addUserToList(user: AuthUser): Promise<void> {
        logs.start();

        if (!mailchimp) {
            logs.mailchimpNotInitialized();
            return;
        }

        const { email, uid } = user;
        if (!email) {
            logs.userNoEmail();
            return;
        }

        try {
            logs.userAdding(uid as string, config.mailchimpAudienceId);
            // this call is not retried, as a 404 here indicates
            //  the audience ID is incorrect which will not change.
            const results = await mailchimp.lists.addListMember(config.mailchimpAudienceId, {
                email_address: email,
                status: config.mailchimpContactStatus,
            });

            logs.userAdded(uid as string, config.mailchimpAudienceId, results.id, config.mailchimpContactStatus);
            logs.complete();
        } catch (err: any) {
            if (err.title === "Member Exists") {
                logs.userAlreadyInAudience();
            } else {
                logs.errorAddUser(err);
            }
        }
    }

    async function removeUserFromList(user: AuthUser): Promise<void> {
        logs.start();

        if (!mailchimp) {
            logs.mailchimpNotInitialized();
            return;
        }

        const { email, uid } = user;
        if (!email) {
            logs.userNoEmail();
            return;
        }

        try {
            const hashed = subscriberHasher(email);

            logs.userRemoving(uid as string, hashed, config.mailchimpAudienceId);
            await retry(() => mailchimp.lists.deleteListMember(config.mailchimpAudienceId, hashed), errorFilterFor404);
            logs.userRemoved(uid as string, hashed, config.mailchimpAudienceId);
            logs.complete();
        } catch (err: any) {
            if (err.title === "Method Not Allowed") {
                logs.userNotInAudience();
            } else {
                logs.errorRemoveUser(err);
            }
        }
    }

    async function memberTagsHandler(event: Change): Promise<void> {
        // If an empty JSON configuration was provided then consider function as NO-OP
        if (_.isEmpty(config.mailchimpMemberTags)) return;

        try {
            // Get the configuration settings for mailchimp tags as is defined in extension.yml
            const tagsConfig = config.mailchimpMemberTags;

            // Validate proper configuration settings were provided
            if (!mailchimp) {
                logs.mailchimpNotInitialized();
                return;
            }
            if (!tagsConfig.memberTags) {
                logger.log(`A property named 'memberTags' is required`);
                return;
            }
            if (!Array.isArray(tagsConfig.memberTags)) {
                logger.log('"memberTags" must be an array');
                return;
            }

            // Get snapshot of document before & after write event
            const prevDoc = event && event.before && event.before.data();
            const newDoc = event && event.after && event.after.data();

            // Retrieves subscriber tags before/after write event
            const getTagsFromEventSnapshot = (snapshot: unknown): unknown[] =>
                tagsConfig.memberTags.reduce((acc: unknown[], tagConfig: string | { documentPath: string }) => {
                    const tags = resolveValueFromDocumentPath(snapshot, tagConfig);
                    if (Array.isArray(tags) && tags && tags.length) {
                        return [...acc, ...tags];
                    }
                    if (tags) {
                        return acc.concat(tags);
                    }
                    return acc;
                }, []);

            // Determine all the tags prior to write event
            const prevTags = prevDoc ? getTagsFromEventSnapshot(prevDoc) : [];
            // Determine all the tags after write event
            const newTags = newDoc ? getTagsFromEventSnapshot(newDoc) : [];

            // Compute the delta between existing/new tags
            const tagsToRemove = prevTags.filter((tag) => !newTags.includes(tag)).map((tag) => ({ name: tag, status: "inactive" }));
            const tagsToAdd = newTags.filter((tag) => !prevTags.includes(tag)).map((tag) => ({ name: tag, status: "active" }));
            const tags = [...tagsToRemove, ...tagsToAdd];

            // Compute the mailchimp subscriber email hash
            const subscriberHash = subscriberHasher(getSubscriberEmail(prevDoc, newDoc, tagsConfig.subscriberEmail));

            // Invoke mailchimp API with updated tags
            if (tags && tags.length) {
                await retry(() => mailchimp.lists.updateListMemberTags(config.mailchimpAudienceId, subscriberHash, { tags }), errorFilterFor404);
            }
        } catch (e) {
            logger.log(e);
        }
    }

    async function mergeFieldsHandler(event: Change): Promise<void> {
        // If an empty JSON configuration was provided then consider function as NO-OP
        if (_.isEmpty(config.mailchimpMergeField)) return;

        try {
            // Get the configuration settings for mailchimp merge fields as is defined in extension.yml
            const mergeFieldsConfig = config.mailchimpMergeField;

            // Validate proper configuration settings were provided
            if (!mailchimp) {
                logs.mailchimpNotInitialized();
                return;
            }
            if (!mergeFieldsConfig.mergeFields || _.isEmpty(mergeFieldsConfig.mergeFields)) {
                logger.log(`A property named 'mergeFields' is required`);
                return;
            }
            if (!_.isObject(mergeFieldsConfig.mergeFields)) {
                logger.log("Merge Fields config must be an object");
                return;
            }

            // Get snapshot of document before & after write event
            const prevDoc = event && event.before && event.before.data();
            const newDoc = event && event.after && event.after.data();

            // Determine all the merge prior to write event
            const mergeFieldsToUpdate = Object.entries(mergeFieldsConfig.mergeFields as Record<string, any>).reduce(
                (acc: Record<string, unknown>, [documentPath, mergeFieldConfig]) => {
                    const mergeFieldName = _.isObject(mergeFieldConfig) ? (mergeFieldConfig as any).mailchimpFieldName : mergeFieldConfig;

                    const prevMergeFieldValue = jmespath.search(prevDoc as never, documentPath);
                    // lookup the same field value in new snapshot
                    const newMergeFieldValue = jmespath.search(newDoc as never, documentPath) ?? "";

                    // if delta exists or the field should always be sent, then update accumulator collection
                    if (
                        prevMergeFieldValue !== newMergeFieldValue ||
                        (_.isObject(mergeFieldConfig) && (mergeFieldConfig as any).when && (mergeFieldConfig as any).when === "always")
                    ) {
                        const conversionToApply =
                            _.isObject(mergeFieldConfig) && (mergeFieldConfig as any).typeConversion ? (mergeFieldConfig as any).typeConversion : "none";
                        let finalValue = newMergeFieldValue;
                        switch (conversionToApply) {
                            case "timestampToDate":
                                finalValue = convertTimestampToMailchimpDate(newMergeFieldValue);
                                break;
                            case "stringToNumber":
                                finalValue = Number(newMergeFieldValue);
                                assert(!isNaN(finalValue), `${newMergeFieldValue} could not be converted to a number.`);
                                break;
                            default:
                                break;
                        }
                        _.set(acc, mergeFieldName, finalValue);
                    }
                    return acc;
                },
                {},
            );

            // Compute the mailchimp subscriber email hash
            const subscriberHash = subscriberHasher(getSubscriberEmail(prevDoc, newDoc, mergeFieldsConfig.subscriberEmail));

            const params: Record<string, unknown> = {
                status_if_new: config.mailchimpContactStatus,
                email_address: _.get(newDoc, mergeFieldsConfig.subscriberEmail),
            };

            if (!_.isEmpty(mergeFieldsToUpdate)) {
                params.merge_fields = mergeFieldsToUpdate;
            }

            // sync status if opted in
            if (_.isObject(mergeFieldsConfig.statusField)) {
                const { documentPath, statusFormat } = mergeFieldsConfig.statusField as { documentPath: string; statusFormat?: string };
                let prevStatusValue = jmespath.search(prevDoc as never, documentPath) ?? "";
                // lookup the same field value in new snapshot
                let newStatusValue = jmespath.search(newDoc as never, documentPath) ?? "";

                if (statusFormat && statusFormat === "boolean") {
                    prevStatusValue = prevStatusValue ? "subscribed" : "unsubscribed";
                    newStatusValue = newStatusValue ? "subscribed" : "unsubscribed";
                }

                if (prevStatusValue !== newStatusValue) {
                    params.status = newStatusValue;
                    params.status_if_new = newStatusValue;
                }
            }

            // Invoke mailchimp API with updated data
            if (params.merge_fields || params.status) {
                await retry(() => mailchimp.lists.setListMember(config.mailchimpAudienceId, subscriberHash, params), errorFilterFor404);
            }
        } catch (e) {
            logger.log(e);
        }
    }

    async function memberEventsHandler(event: Change): Promise<void> {
        // If an empty JSON configuration was provided then consider function as NO-OP
        if (_.isEmpty(config.mailchimpMemberEvents)) return;

        try {
            // Get the configuration settings for mailchimp custom events as is defined in extension.yml
            const eventsConfig = config.mailchimpMemberEvents;

            // Validate proper configuration settings were provided
            if (!mailchimp) {
                logs.mailchimpNotInitialized();
                return;
            }
            if (!eventsConfig.memberEvents) {
                logger.log(`A property named 'memberEvents' is required`);
                return;
            }
            if (!Array.isArray(eventsConfig.memberEvents)) {
                logger.log(`'memberEvents' property must be an array`);
                return;
            }

            // Get snapshot of document before & after write event
            const prevDoc = event && event.before && event.before.data();
            const newDoc = event && event.after && event.after.data();

            // Retrieves subscriber tags before/after write event
            const getMemberEventsFromSnapshot = (snapshot: unknown): unknown[] =>
                eventsConfig.memberEvents.reduce((acc: unknown[], memberEventConfiguration: string | { documentPath: string }) => {
                    const events = resolveValueFromDocumentPath(snapshot, memberEventConfiguration);
                    if (Array.isArray(events) && events && events.length) {
                        return [...acc, ...events];
                    }
                    if (events) {
                        return acc.concat(events);
                    }
                    return acc;
                }, []);

            // Get all member events prior to write event
            const prevEvents = prevDoc ? getMemberEventsFromSnapshot(prevDoc) : [];
            // Get all member events after write event
            const newEvents = newDoc ? getMemberEventsFromSnapshot(newDoc) : [];
            // Find the intersection of both collections
            const memberEvents = newEvents.filter((e) => !prevEvents.includes(e));

            // Compute the mailchimp subscriber email hash
            const subscriberHash = subscriberHasher(getSubscriberEmail(prevDoc, newDoc, eventsConfig.subscriberEmail));

            // Invoke mailchimp API with new events
            if (memberEvents && memberEvents.length) {
                const requests = memberEvents.reduce((acc: Promise<unknown>[], name) => {
                    acc.push(retry(() => mailchimp.lists.createListMemberEvent(config.mailchimpAudienceId, subscriberHash, { name }), errorFilterFor404));
                    return acc;
                }, []);
                await Promise.all(requests);
            }
        } catch (e) {
            logger.log(e);
        }
    }

    return {
        init,
        processConfig,
        /** The configuration the handlers read (after init or processConfig). */
        config: () => config,
        addUserToList,
        removeUserFromList,
        memberTagsHandler,
        mergeFieldsHandler,
        memberEventsHandler,
    };
}

export type Api = ReturnType<typeof createApi>;
