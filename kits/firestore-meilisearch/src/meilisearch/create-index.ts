// Modified by Fuego, 2026: ES module import paths.
import { MeiliSearch, Index } from 'meilisearch'
import { MeilisearchConfig } from '../types.js'
import { constructClientAgents } from './agents.js'

/**
 * initMeilisearchIndex
 * @param {MeilisearchConfig} - Meilisearch configuration
 * @return {Index}
 */
export function initMeilisearchIndex({
  host,
  apiKey,
  indexUid,
}: MeilisearchConfig): Index {
  const client = new MeiliSearch({
    host,
    apiKey,
    clientAgents: constructClientAgents(),
  })

  return client.index(indexUid)
}
