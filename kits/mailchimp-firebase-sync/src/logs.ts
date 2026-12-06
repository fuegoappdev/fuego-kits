/*
 * Copyright 2019 Google LLC
 * Modified by Fuego, 2026: TypeScript; init() takes the configuration it
 * logs and masks the Mailchimp API key in it (the extension logged the key in
 * clear). Every message is the extension's, word for word.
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

import { logger } from "firebase-functions/logger";

/** The API key as init() logs it: its data center suffix only. */
export function maskApiKey(apiKey: unknown): unknown {
    if (typeof apiKey !== "string" || apiKey === "") return apiKey;
    const dash = apiKey.lastIndexOf("-");
    return dash >= 0 ? `***${apiKey.slice(dash)}` : "***";
}

export const complete = () => {
    logger.log("Completed execution of extension");
};
export const userAlreadyInAudience = () => {
    logger.log("Attempted added user already in mailchimp audience");
};
export const errorAddUser = (err: unknown) => {
    logger.error("Error when adding user to Mailchimp audience", err);
};
export const userNotInAudience = () => {
    logger.log("Attempted removal failed, member deletion not allowed. Probably because member has already been removed from audience");
};
export const errorRemoveUser = (err: unknown) => {
    logger.error("Error when removing user from Mailchimp audience", err);
};
export const init = (config: object) => {
    const shown = { ...(config as Record<string, unknown>) };
    if ("mailchimpOAuthToken" in shown) shown.mailchimpOAuthToken = maskApiKey(shown.mailchimpOAuthToken);
    logger.log("Initializing extension with configuration", shown);
};
export const initError = (err: unknown) => {
    logger.error("Error when initializing extension", err);
};
export const mailchimpNotInitialized = () => {
    logger.error("Mailchimp was not initialized correctly, check for errors in the logs");
};
export const start = () => {
    logger.log("Started execution of extension with configuration");
};
export const userAdded = (userId: string, audienceId: string, mailchimpId: string, status: string) => {
    logger.log(`Added user: ${userId} with status '${status}' to Mailchimp audience: ${audienceId} with Mailchimp ID: ${mailchimpId}`);
};
export const userAdding = (userId: string, audienceId: string) => {
    logger.log(`Adding user: ${userId} to Mailchimp audience: ${audienceId}`);
};
export const userNoEmail = () => {
    logger.log("User does not have an email");
};
export const userRemoved = (userId: string, hashedEmail: string, audienceId: string) => {
    logger.log(`Removed user: ${userId} with hashed email: ${hashedEmail} from Mailchimp audience: ${audienceId}`);
};
export const userRemoving = (userId: string, hashedEmail: string, audienceId: string) => {
    logger.log(`Removing user: ${userId} with hashed email: ${hashedEmail} from Mailchimp audience: ${audienceId}`);
};
export const attemptFailed = (attempt: number, retries: number) => {
    if (attempt >= retries) {
        let content = `Attempt ${attempt} failed. Max retries (${retries}) reached, failing operation.`;
        if (retries === 0) {
            content += ` If this looks to be a transient error, please set the MAILCHIMP_RETRY_ATTEMPTS configuration value to non-zero value.`;
        }
        logger.warn(content);
    } else {
        logger.warn(`Attempt ${attempt} failed. Waiting to attempt retry of operation. Max retries: ${retries}.`);
    }
};
export const subsequentAttemptRecovered = (attempt: number) => {
    logger.info(`Attempt ${attempt} succeeded, operation recovered.`);
};
