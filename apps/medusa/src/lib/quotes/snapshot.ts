import { createHash } from "node:crypto"

import { canonicalJson } from "@forma/contracts/commission"

/**
 * SHA-256 over the canonical JSON form of a quote price snapshot.
 *
 * The digest travels beside the snapshot on the quote row, and acceptance
 * echoes it: a price the customer cannot prove is not the price they agreed to.
 * Hashing stays server-side so `@forma/contracts` never imports `node:crypto`.
 */
export function quoteSnapshotSha256(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex")
}

/** Length-independent-safe comparison for two hex digests. */
export function digestsMatch(left: string, right: string): boolean {
  if (left.length !== right.length) return false
  let diff = 0
  for (let index = 0; index < left.length; index += 1) {
    diff |= left.charCodeAt(index) ^ right.charCodeAt(index)
  }
  return diff === 0
}
