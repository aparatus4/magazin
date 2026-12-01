import { createHash } from "node:crypto"

import { canonicalJson } from "@forma/contracts/commission"

/**
 * SHA-256 over the canonical JSON form of a snapshot.
 *
 * The digest is what the charge/commission rows carry next to the snapshot, so
 * a stored price can be re-verified later without trusting the JSON column's
 * key order. Hashing lives on the server only: `@forma/contracts` stays free of
 * `node:crypto` so browser bundles never pull it in.
 */
export function snapshotSha256(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex")
}

/** Constant-time-ish comparison for two hex digests of equal length. */
export function digestsMatch(left: string, right: string): boolean {
  if (left.length !== right.length) return false
  let diff = 0
  for (let index = 0; index < left.length; index += 1) {
    diff |= left.charCodeAt(index) ^ right.charCodeAt(index)
  }
  return diff === 0
}
