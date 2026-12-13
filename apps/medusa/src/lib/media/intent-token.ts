import { createHmac, timingSafeEqual } from "node:crypto"

/**
 * The upload-intent token (§8.7.3 A3).
 *
 * `UPLOAD_INTENT_SECRET` signs one short-lived statement: "asset X was
 * authorized to be written to staging key K until T". The token is sent as the
 * `x-amz-meta-intent` request header, stored by the bucket as object metadata,
 * and re-derived at finalize time. A client that PUTs some other object into
 * the staging bucket produces metadata that does not match, so the upload is
 * refused even though the bytes exist.
 *
 * The token is deterministic for the same (asset, key, expiry): nothing else has
 * to be persisted to verify it, which keeps a stolen database dump from being
 * enough to forge one.
 */

/** 32 bytes of HMAC-SHA256 as base64url — 43 characters, per the contract. */
const TOKEN_LENGTH = 43

export type IntentTokenInput = {
  secret: string
  assetId: string
  objectKey: string
  expiresAt: Date
}

function payloadOf(input: IntentTokenInput): string {
  return `v1\n${input.assetId}\n${input.objectKey}\n${input.expiresAt.getTime()}`
}

export function mintIntentToken(input: IntentTokenInput): string {
  if (!input.secret || input.secret.length < 32) {
    throw new Error("INTENT_SECRET_TOO_SHORT")
  }
  return createHmac("sha256", input.secret)
    .update(payloadOf(input))
    .digest("base64url")
}

/** Constant-time comparison; a malformed token simply fails. */
export function verifyIntentToken(token: string | undefined | null, input: IntentTokenInput): boolean {
  if (typeof token !== "string" || token.length !== TOKEN_LENGTH) return false
  let expected: string
  try {
    expected = mintIntentToken(input)
  } catch {
    return false
  }
  const left = Buffer.from(token)
  const right = Buffer.from(expected)
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}
