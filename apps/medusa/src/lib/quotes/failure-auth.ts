import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"

import {
  QUOTE_FAILURE_HEADERS,
  QUOTE_FAILURE_SIGNATURE_PREFIX,
  QUOTE_FAILURE_SIGNATURE_TOLERANCE_MS,
} from "@forma/contracts/quote"

import {
  parseResultKeyring,
  sha256Hex,
  type ResultHeaderBag,
  type ResultKeyring,
} from "../media/result-auth"
import { isPlaceholderValue } from "../env"

/**
 * Authentication for the supervisor's analysis-failure report (§9.7 item 2562).
 *
 * The private-media worker's result sink and this route are the two
 * server-to-server surfaces in the API, and they share a shape but not a
 * credential: each has its own keyring and its own signature prefix, so a key
 * that can settle a media result cannot report a parser failure. The keyring
 * parser and the digest helper are shared with `lib/media/result-auth.ts` on
 * purpose — one syntax, one hashing rule — while the decision below is written
 * out so the refusal codes stay route-specific.
 *
 * Pure on purpose: no `req`, no `process.env`, no Redis. The route collects the
 * headers and the raw body, this module decides, and a test proves both the
 * accept and every refusal without a server.
 */

const KEY_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/
const NONCE_PATTERN = /^[a-f0-9]{32}$/
const SIGNATURE_PATTERN = /^[a-f0-9]{64}$/
const TIMESTAMP_PATTERN = /^\d{1,15}$/

export type FailureAuthRefusal =
  | "FAILURE_AUTH_MISSING"
  | "FAILURE_KEY_UNKNOWN"
  | "FAILURE_TIMESTAMP_INVALID"
  | "FAILURE_SIGNATURE_INVALID"

export type FailureAuthDecision =
  | { ok: true; keyId: string; nonce: string }
  | { ok: false; refusal: FailureAuthRefusal }

/**
 * `QUOTE_ANALYSIS_FAILURE_KEYS` is `kid=secret[,kid=secret]`. Two entries are
 * how a key rotates without an outage. Issues name the key id and the rule and
 * never the value.
 */
export function resolveFailureKeyring(
  source: NodeJS.ProcessEnv = process.env,
): ResultKeyring {
  const raw = source.QUOTE_ANALYSIS_FAILURE_KEYS?.trim()
  if (!raw || isPlaceholderValue(raw)) {
    throw new Error("MEDIA_NOT_CONFIGURED: missing QUOTE_ANALYSIS_FAILURE_KEYS")
  }
  const { keyring, issues } = parseResultKeyring(raw)
  if (issues.length > 0) {
    throw new Error(
      `MEDIA_NOT_CONFIGURED: invalid QUOTE_ANALYSIS_FAILURE_KEYS (${issues.join("; ")})`,
    )
  }
  if (keyring.size === 0) {
    throw new Error("MEDIA_NOT_CONFIGURED: missing QUOTE_ANALYSIS_FAILURE_KEYS")
  }
  return keyring
}

/** The exact string both sides sign. Newline-separated, prefixed by purpose. */
export function failureSignatureInput(input: {
  keyId: string
  timestamp: string
  nonce: string
  bodySha256: string
}): string {
  return [
    QUOTE_FAILURE_SIGNATURE_PREFIX,
    input.keyId,
    input.timestamp,
    input.nonce,
    input.bodySha256,
  ].join("\n")
}

function firstHeader(headers: ResultHeaderBag, name: string): string | null {
  const value = headers[name]
  const single = Array.isArray(value) ? value[0] : value
  return typeof single === "string" && single.length > 0 ? single : null
}

/**
 * Decide one report. Order is deliberate: presence, then key, then clock, then
 * signature — a caller that does not even name a known key learns nothing about
 * the clock rule.
 */
export function verifyFailureSignature(input: {
  keyring: ResultKeyring
  headers: ResultHeaderBag
  rawBody: Buffer | string | undefined
  now: Date
  toleranceMs?: number
}): FailureAuthDecision {
  const keyId = firstHeader(input.headers, QUOTE_FAILURE_HEADERS.keyId)
  const timestamp = firstHeader(input.headers, QUOTE_FAILURE_HEADERS.timestamp)
  const nonce = firstHeader(input.headers, QUOTE_FAILURE_HEADERS.nonce)
  const signature = firstHeader(input.headers, QUOTE_FAILURE_HEADERS.signature)

  if (!keyId || !timestamp || !nonce || !signature || input.rawBody === undefined) {
    return { ok: false, refusal: "FAILURE_AUTH_MISSING" }
  }

  const secret = input.keyring.get(keyId)
  if (!secret) return { ok: false, refusal: "FAILURE_KEY_UNKNOWN" }

  if (!TIMESTAMP_PATTERN.test(timestamp) || !NONCE_PATTERN.test(nonce)) {
    return { ok: false, refusal: "FAILURE_TIMESTAMP_INVALID" }
  }
  const timestampMs = Number(timestamp)
  if (!Number.isSafeInteger(timestampMs)) {
    return { ok: false, refusal: "FAILURE_TIMESTAMP_INVALID" }
  }
  const tolerance = input.toleranceMs ?? QUOTE_FAILURE_SIGNATURE_TOLERANCE_MS
  if (Math.abs(input.now.getTime() - timestampMs) > tolerance) {
    return { ok: false, refusal: "FAILURE_TIMESTAMP_INVALID" }
  }

  if (!SIGNATURE_PATTERN.test(signature)) {
    return { ok: false, refusal: "FAILURE_SIGNATURE_INVALID" }
  }

  const expected = createHmac("sha256", secret)
    .update(
      failureSignatureInput({
        keyId,
        timestamp,
        nonce,
        bodySha256: sha256Hex(input.rawBody),
      }),
    )
    .digest("hex")

  // Both are 64 lower-case hex characters, so the buffers are the same width
  // and `timingSafeEqual` cannot throw on a length mismatch.
  const matches = timingSafeEqual(
    Buffer.from(expected, "utf8"),
    Buffer.from(signature, "utf8"),
  )
  if (!matches) return { ok: false, refusal: "FAILURE_SIGNATURE_INVALID" }

  return { ok: true, keyId, nonce }
}

/**
 * The producer half, used by tests and by the live verification matrix so the
 * verifier signs exactly what the supervisor signs. A fresh nonce per call.
 */
export function signFailureRequest(input: {
  keyId: string
  secret: string
  body: string
  now?: Date
  nonce?: string
}): Record<string, string> {
  const timestamp = String((input.now ?? new Date()).getTime())
  const nonce = input.nonce ?? randomBytes(16).toString("hex")
  const signature = createHmac("sha256", input.secret)
    .update(
      failureSignatureInput({
        keyId: input.keyId,
        timestamp,
        nonce,
        bodySha256: sha256Hex(input.body),
      }),
    )
    .digest("hex")

  return {
    [QUOTE_FAILURE_HEADERS.keyId]: input.keyId,
    [QUOTE_FAILURE_HEADERS.timestamp]: timestamp,
    [QUOTE_FAILURE_HEADERS.nonce]: nonce,
    [QUOTE_FAILURE_HEADERS.signature]: signature,
  }
}

/** Structural check the verifier uses to fail with a useful message. */
export function isValidKeyId(value: string): boolean {
  return KEY_ID_PATTERN.test(value)
}
