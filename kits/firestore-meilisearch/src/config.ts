'use strict'
/*
 * Copyright 2022 Meilisearch
 * Modified by Fuego, 2026: the params of extension.yaml as firebase-functions
 * params, read inside the handler instead of at module load. LOCATION is not
 * a param of the kit (see below).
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

// The params of the extension's extension.yaml (0.4.0): same names, labels,
// descriptions, defaults and validation. tests/migration.test.ts checks them
// against a copy of extension.yaml. LOCATION, the extension's function
// location, is not declared: Fuego's migration turns it into the function's
// default region. Values are read in configFromParams(), inside the handler,
// never at module load.
import { defineSecret, defineString } from 'firebase-functions/params'
import { MeilisearchConfig } from './types.js'

export const COLLECTION_PATH = defineString('COLLECTION_PATH', {
  label: 'Collection path',
  description:
    'What is the path of the collection you would like to export into Meilisearch?',
  input: {
    text: {
      example: 'example: my_collection',
      validationRegex: '^[^/]+(/[^/]+/[^/]+)*$',
      validationErrorMessage: 'Must be a valid Cloud Firestore Collection.',
    },
  },
})

export const MEILISEARCH_FIELDS_TO_INDEX = defineString(
  'MEILISEARCH_FIELDS_TO_INDEX',
  {
    label: 'Fields to index in Meilisearch',
    description:
      'What fields do you want to index in Meilisearch? Create a comma-separated list of the field names, or leave it blank to include all fields. The id field is always indexed even when omitted from the list.',
    default: '',
    input: {
      text: {
        example: 'example: name,description,...',
        validationRegex: '^[^,]?[a-zA-Z-_0-9,]*[^,]$',
        validationErrorMessage:
          'Fields must be given through a comma-separated list.',
      },
    },
  }
)

export const MEILISEARCH_INDEX_NAME = defineString('MEILISEARCH_INDEX_NAME', {
  label: 'Meilisearch Index Name',
  description: 'What Meilisearch index do you want to index your data in?',
  input: {
    text: {
      example: 'example: my_index',
      validationRegex: '^[0-9A-Za-z_-]+$',
      validationErrorMessage:
        'Must be a valid Index format. Index uid can be of type integer or string only composed of alphanumeric characters, hyphens (-) and underscores (_). Check out our guide on [index creation](https://docs.meilisearch.com/learn/core_concepts/indexes.html#index-creation).',
    },
  },
})

export const MEILISEARCH_HOST = defineString('MEILISEARCH_HOST', {
  label: 'Meilisearch host',
  description:
    'What is the URL of the host of your Meilisearch database? Make sure your URL starts with `http://` or `https://`',
  input: { text: { example: 'example: my-meilisearch-host.com' } },
})

export const MEILISEARCH_API_KEY = defineSecret('MEILISEARCH_API_KEY', {
  label: 'Meilisearch API key',
  description:
    'What is your Meilisearch API key with permission to perform actions on indexes? Both the API keys and the master key are valid choices but we strongly recommend using an API key for security purposes. Check out our guide on [security](https://docs.meilisearch.com/learn/security/master_api_keys.html).',
})

/** The extension's config object, same keys. */
export type PluginConfiguration = {
  location: string
  collectionPath: string
  meilisearch: MeilisearchConfig
}

/**
 * The configuration of the running instance. Call it inside a handler. The
 * extension read LOCATION, which the Extensions platform set (falling back
 * to europe-west1); a kit has no such variable, so the function's own region
 * stands in for it.
 */
export function configFromParams(
  env: NodeJS.ProcessEnv = process.env
): PluginConfiguration {
  return {
    location: env.LOCATION || env.FUNCTION_REGION || 'europe-west1',
    collectionPath: COLLECTION_PATH.value() || '',
    meilisearch: {
      host: MEILISEARCH_HOST.value() || '',
      apiKey: secretValue(),
      indexUid: MEILISEARCH_INDEX_NAME.value() || '',
      fieldsToIndex: MEILISEARCH_FIELDS_TO_INDEX.value() || '',
    },
  }
}

// The extension's key was optional and read as '' when unset.
function secretValue(): string {
  try {
    return MEILISEARCH_API_KEY.value() || ''
  } catch {
    return ''
  }
}
