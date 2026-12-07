/*
 * Copyright 2019 Google LLC
 * Modified by Fuego, 2026: Firestore and the events are passed in instead of
 * being started in the constructor, so the module has no side effect.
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

import { type DocumentSnapshot, FieldValue, type Firestore } from "firebase-admin/firestore";
import type { Change } from "firebase-functions/firestore";
import { logger } from "firebase-functions/logger";

import type * as eventsModule from "./events.js";
import * as logs from "./logs.js";

enum ChangeType {
    CREATE,
    DELETE,
    UPDATE,
}

/** What the shortener writes with and reports to. */
export interface ShortenerContext {
    /** The instance's database (the DATABASE param). */
    firestore: Firestore;
    events: Pick<typeof eventsModule, "recordErrorEvent" | "recordSuccessEvent">;
}

export abstract class FirestoreUrlShortener {
    protected logs = logs;

    constructor(
        protected urlFieldName: string,
        protected shortUrlFieldName: string,
        protected context: ShortenerContext,
    ) {}

    public async onDocumentWrite(change: Change<DocumentSnapshot>) {
        const events = this.context.events;
        this.logs.start();

        if (this.urlFieldName === this.shortUrlFieldName) {
            this.logs.fieldNamesNotDifferent();
            return;
        }

        const changeType = this.getChangeType(change);

        try {
            switch (changeType) {
                case ChangeType.CREATE:
                    await this.handleCreateDocument(change.after);
                    break;
                case ChangeType.DELETE:
                    this.handleDeleteDocument();
                    break;
                case ChangeType.UPDATE:
                    await this.handleUpdateDocument(change.before, change.after);
                    break;
                default: {
                    const err = new Error(`Invalid change type: ${changeType}`);
                    await events.recordErrorEvent(err);
                    throw err;
                }
            }

            this.logs.complete();
        } catch (err) {
            logger.error("Error in extension execution", err);
            await events.recordErrorEvent(err instanceof Error ? err : new Error(String(err)));
            throw err;
        }
    }

    protected extractUrl(snapshot: DocumentSnapshot) {
        const data = snapshot.data();
        return data ? data[this.urlFieldName] : undefined;
    }

    private getChangeType(change: Change<DocumentSnapshot>) {
        if (!change.after.exists) {
            return ChangeType.DELETE;
        }
        if (!change.before.exists) {
            return ChangeType.CREATE;
        }
        return ChangeType.UPDATE;
    }

    private async handleCreateDocument(snapshot: DocumentSnapshot) {
        const url = this.extractUrl(snapshot);
        if (url) {
            this.logs.documentCreatedWithUrl();
            await this.shortenUrl(snapshot);
        } else {
            this.logs.documentCreatedNoUrl();
        }
    }

    private handleDeleteDocument() {
        this.logs.documentDeleted();
    }

    private async handleUpdateDocument(before: DocumentSnapshot, after: DocumentSnapshot) {
        const urlAfter = this.extractUrl(after);
        const urlBefore = this.extractUrl(before);

        if (urlAfter === urlBefore) {
            this.logs.documentUpdatedUnchangedUrl();
        } else if (urlAfter) {
            this.logs.documentUpdatedChangedUrl();
            await this.shortenUrl(after);
        } else if (urlBefore) {
            this.logs.documentUpdatedDeletedUrl();
            await this.updateShortUrl(after, FieldValue.delete());
        } else {
            this.logs.documentUpdatedNoUrl();
        }
    }

    protected abstract shortenUrl(snapshot: DocumentSnapshot): Promise<void>;

    protected async updateShortUrl(snapshot: DocumentSnapshot, url: any): Promise<void> {
        this.logs.updateDocument(snapshot.ref.path);

        // Wrapping in transaction to allow for automatic retries
        await this.context.firestore.runTransaction((transaction) => {
            transaction.update(snapshot.ref, this.shortUrlFieldName, url);
            return Promise.resolve();
        });

        this.logs.updateDocumentComplete(snapshot.ref.path);
        await this.context.events.recordSuccessEvent({
            subject: snapshot.ref.path,
            data: { url },
        });
    }
}
