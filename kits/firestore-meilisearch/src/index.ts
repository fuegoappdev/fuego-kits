'use strict'
/*
 * Copyright 2022 Meilisearch
 * Modified by Fuego, 2026: a function kit. The 1st gen trigger becomes its 2nd
 * gen form, declared with params, roles and the secret; the Meilisearch
 * client and the configuration start on the first event instead of at
 * module load.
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

// The kit's deploy surface: params, roles and the exported function, nothing
// else. No param.value() and no network here.
import type { DocumentSnapshot } from 'firebase-admin/firestore'
import type { Change } from 'firebase-functions/firestore'
import { onDocumentWritten } from 'firebase-functions/firestore'
import { expr } from 'firebase-functions/params'
import { requiresRole } from 'firebase-functions/v2'
import { COLLECTION_PATH, MEILISEARCH_API_KEY, configFromParams } from './config.js'
import { handleWrite, type MeilisearchIndex } from './lib.js'
import * as logs from './logs.js'
import { initMeilisearchIndex } from './meilisearch/create-index.js'

export const KIT_ID = 'firestore-meilisearch'

// A 2nd gen Firestore trigger is delivered by Eventarc to the function's
// Cloud Run service: the function's service account receives the event and
// invokes the service. The handler reads no Firestore data (the event carries
// the document), so no Firestore role.
requiresRole('roles/eventarc.eventReceiver')
requiresRole('roles/run.invoker')

let started: { index: MeilisearchIndex; config: ReturnType<typeof configFromParams> } | undefined

/** The index of this instance, started on the first event. */
function start() {
  if (!started) {
    const config = configFromParams()
    logs.configure(config)
    const index = initMeilisearchIndex(config.meilisearch)
    logs.init()
    started = { index, config }
  }
  return started
}

/**
 * IndexingWorker is responsible for aggregating a defined field from a Firestore collection into a Meilisearch index.
 * It is controlled by a Firestore handler.
 */
export const indexingWorker = onDocumentWritten(
  {
    // The extension watched the (default) database only.
    document: expr`${COLLECTION_PATH}/{documentId}`,
    secrets: [MEILISEARCH_API_KEY],
  },
  async (event): Promise<void> => {
    if (!event.data) return
    const { index, config } = start()
    await handleWrite(event.data as Change<DocumentSnapshot>, index, config)
  }
)
