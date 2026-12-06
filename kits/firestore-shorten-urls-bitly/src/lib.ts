/*
 * Copyright 2019 Google LLC
 * Modified by Fuego, 2026: the Bitly shortener and the trigger's body of the
 * extension's index.ts, with fetch, Firestore and the events passed in, so
 * the tests can call them and nothing runs at module load.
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

// Handlers over injected clients: what the unit tests call. Importing this
// file has no side effect (it is the package's "./lib" export).
import type { DocumentSnapshot } from "firebase-admin/firestore";
import type { Change, FirestoreEvent } from "firebase-functions/firestore";

import { FirestoreUrlShortener, type ShortenerContext } from "./abstract-shortener.js";
import type * as eventsModule from "./events.js";
import * as logs from "./logs.js";

export { FirestoreUrlShortener, type ShortenerContext } from "./abstract-shortener.js";
export type { Config } from "./config.js";

/** Bitly's endpoint, as the extension called it. */
export const BITLY_API_URL = "https://api-ssl.bitly.com/v4/bitlinks";

interface BitlyResponse {
    link?: string;
}

export interface BitlyContext extends ShortenerContext {
    fetch: typeof fetch;
    /** BITLY_API_URL, except in the emulator test. */
    bitlyApiUrl: string;
}

export class FirestoreBitlyUrlShortener extends FirestoreUrlShortener {
    constructor(
        urlFieldName: string,
        shortUrlFieldName: string,
        private bitlyAccessToken: string,
        private bitly: BitlyContext,
    ) {
        super(urlFieldName, shortUrlFieldName, bitly);
    }

    protected async shortenUrl(snapshot: DocumentSnapshot): Promise<void> {
        const url = this.extractUrl(snapshot);
        logs.shortenUrl(url);

        try {
            const response = await this.bitly.fetch(this.bitly.bitlyApiUrl, {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${this.bitlyAccessToken}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({ long_url: url }),
            });

            if (!response.ok) {
                throw new Error(`Error shortening URL: ${response.statusText}`);
            }

            const data: BitlyResponse = await response.json();

            if (data.link) {
                logs.shortenUrlComplete(data.link);
                await this.updateShortUrl(snapshot, data.link);
            } else {
                throw new Error("Bitly response did not contain a link.");
            }
        } catch (err) {
            // As in the extension: a failed shortening is logged, not thrown,
            // so the event is not retried and no onError event is sent.
            logs.error(err);
        }
    }
}

export type WriteEvent = FirestoreEvent<Change<DocumentSnapshot> | undefined, Record<string, string>>;

/** The body of fsurlshortener: the events around the shortener's run. */
export async function handleWrite(
    event: WriteEvent,
    shortener: Pick<FirestoreUrlShortener, "onDocumentWrite">,
    events: Pick<typeof eventsModule, "recordStartEvent" | "recordCompletionEvent">,
): Promise<void> {
    // firebase-functions 7 adds enumerable v1-compat `context` and `change`
    // getters to the event; leave them out so event payloads stay the same.
    const { data, context: _v1Context, change: _v1Change, ...context } = event as WriteEvent & { context?: unknown; change?: unknown };

    await events.recordStartEvent({ context, change: data });
    await shortener.onDocumentWrite(data as Change<DocumentSnapshot>);
    await events.recordCompletionEvent({ context });
}
