// Modified by Fuego, 2026: ES module import path.
import { version } from '../version.js'

export const constructClientAgents = (
  clientAgents: string[] = []
): string[] => {
  const firebaseAgent = `Meilisearch Firebase (v${version})`

  return clientAgents.concat(firebaseAgent)
}
