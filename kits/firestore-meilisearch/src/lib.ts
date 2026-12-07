'use strict'
/*
 * Copyright 2022 Meilisearch
 * Modified by Fuego, 2026: the trigger's body of the extension's index.ts, with the
 * Meilisearch index and the configuration passed in, so the tests can call
 * it and nothing runs at module load.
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

// Handlers over an injected index: what the unit tests call. Importing this
// file has no side effect (it is the package's "./lib" export).
import type { DocumentSnapshot } from 'firebase-admin/firestore'
import type { Change } from 'firebase-functions/firestore'
import { logger } from 'firebase-functions/logger'
import type { PluginConfiguration } from './config.js'
import * as logs from './logs.js'
import { adaptDocumentForMeilisearch } from './meilisearch-adapter.js'
import { getChangeType, getChangedDocumentId, ChangeType } from './util.js'
import { validateDocumentId } from './validate.js'

export type { PluginConfiguration } from './config.js'
export { adaptDocumentForMeilisearch, adaptFieldsForMeilisearch } from './meilisearch-adapter.js'
export { validateDocumentId } from './validate.js'

/** The calls the function makes on the Meilisearch index. */
export interface MeilisearchIndex {
  addDocuments(
    documents: Record<string, any>[],
    options?: { primaryKey?: string }
  ): Promise<{ taskUid: number }>
  deleteDocument(documentId: string): Promise<{ taskUid: number }>
}

/**
 * The body of indexingWorker: mirrors one document write into the index.
 * @param {Change<DocumentSnapshot>} snapshot The write.
 * @param {MeilisearchIndex} index The instance's Meilisearch index.
 * @param {PluginConfiguration} config The instance's configuration.
 */
export async function handleWrite(
  snapshot: Change<DocumentSnapshot>,
  index: MeilisearchIndex,
  config: PluginConfiguration
): Promise<void> {
  logs.start()
  const changeType = getChangeType(snapshot)
  const documentId = getChangedDocumentId(snapshot)

  switch (changeType) {
    case ChangeType.CREATE:
      await handleAddDocument(documentId, snapshot.after, index, config)
      break
    case ChangeType.DELETE:
      await handleDeleteDocument(documentId, index)
      break
    case ChangeType.UPDATE:
      await handleUpdateDocument(documentId, snapshot.after, index, config)
      break
  }
  logs.complete()
}

/**
 * Handle addition of a document in the Meilisearch index.
 * @param {string} documentId Document id to add.
 * @param {Change} snapshot Snapshot of the data contained in the document read from your Firestore database.
 */
async function handleAddDocument(
  documentId: string,
  snapshot: DocumentSnapshot,
  index: MeilisearchIndex,
  config: PluginConfiguration
): Promise<void> {
  try {
    logs.addDocument(documentId)
    if (validateDocumentId(documentId)) {
      const document = adaptDocumentForMeilisearch(
        documentId,
        snapshot,
        config.meilisearch.fieldsToIndex || ''
      )
      const { taskUid } = await index.addDocuments([document], {
        primaryKey: '_firestore_id',
      })

      logger.info(
        `Document addition request for document with ID ${documentId} added to task list (task ID ${taskUid}).`
      )
    } else {
      logger.error(
        `Could not create document with id: ${documentId}. The document id can only contain case-insensitive alphanumeric characters (abcDEF), hyphens (-) or underscores(_).`
      )
    }
  } catch (e) {
    logs.error(e as Error)
  }
}

/**
 * Handle deletion of a document in the Meilisearch index.
 * @param {string} documentId Document id to delete.
 */
async function handleDeleteDocument(
  documentId: string,
  index: MeilisearchIndex
): Promise<void> {
  try {
    logs.deleteDocument(documentId)
    if (validateDocumentId(documentId)) {
      const { taskUid } = await index.deleteDocument(documentId)

      logger.info(
        `Document deletion request for document with ID ${documentId} added to task list (task ID ${taskUid}).`
      )
    } else {
      logger.error(
        `Could not delete document with id: ${documentId}. The document id can only contain case-insensitive alphanumeric characters (abcDEF), hyphens (-) or underscores(_).`
      )
    }
  } catch (e) {
    logs.error(e as Error)
  }
}

/**
 * Handle update of a document in the Meilisearch index.
 * @param {string} documentId Document id to update.
 * @param {Change} after Snapshot of the data contained in the document read from your Firestore database.
 */
async function handleUpdateDocument(
  documentId: string,
  after: DocumentSnapshot,
  index: MeilisearchIndex,
  config: PluginConfiguration
): Promise<void> {
  try {
    logs.updateDocument(documentId)
    if (validateDocumentId(documentId)) {
      const document = adaptDocumentForMeilisearch(
        documentId,
        after,
        config.meilisearch.fieldsToIndex || ''
      )
      const { taskUid } = await index.addDocuments([document])

      logger.info(
        `Document update request for document with ID ${documentId} added to task list (task ID ${taskUid}).`
      )
    } else {
      logger.error(
        `Could not update document with id: ${documentId}.The document id can only contain case-insensitive alphanumeric characters (abcDEF), hyphens (-) or underscores(_).`
      )
    }
  } catch (e) {
    logs.error(e as Error)
  }
}
