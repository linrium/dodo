import { createHash } from "node:crypto"

export function sha256(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex")
}

export interface CacheKeyParts {
  // [path, contentHash] sorted by path, so input order in config doesn't matter
  inputs: [string, string][]
  model: string
  out: string
  params: Record<string, unknown>
  promptHash: string
}

export function cacheKey(parts: CacheKeyParts): string {
  const canonical = JSON.stringify({
    promptHash: parts.promptHash,
    model: parts.model,
    params: sortedEntries(parts.params),
    inputs: [...parts.inputs].sort((a, b) => a[0].localeCompare(b[0])),
    out: parts.out,
  })
  return sha256(canonical)
}

function sortedEntries(obj: Record<string, unknown>): [string, unknown][] {
  return Object.entries(obj).sort((a, b) => a[0].localeCompare(b[0]))
}
