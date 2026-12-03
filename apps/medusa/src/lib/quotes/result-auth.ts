import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"

import {
  QUOTE_RESULT_HEADERS,
  QUOTE_RESULT_SIGNATURE_PREFIX,
  QUOTE_RESULT_SIGNATURE_TOLERANCE_MS,
} from "@forma/contracts/quote"

import { isPlaceholderValue } from "../env"
import {
  parseResultKeyring,
  sha256Hex,
  type ResultHeaderBag,
  type ResultKeyring,
} from "../media/result-auth"

/**
 * Authentication for the parser's analysis result (§9.7 items 2590/2571).
 *
 * The third server-to-server surface in the API, and it shares the *shape* of
 * the other two without sharing their credentials: the media sink, the quote
 * failure report and this route each have their own keyring and their own
 * signature prefix. A key that can settle a photograph cannot deliver a mesh
 * analysis, and a key that can report a parser failure cannot claim one
 * succeeded.
 *
 * Pure on purpose: no `req`, no `process.env` behind a request, no Redis. The
 * route collects headers and the raw body, this module decides, and a unit spec
 * proves the accept and every refusal without a server.
 */

const KEY_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/
const NONCE_PATTERN = /^[a-f0-9]{32}$/
const SIGNATURE_PATTERN = /^[a-f0-9]{64}$/
const TIMESTAMP_PATTERN = /^\d{1,15}$/
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/

export type AnalysisResultAuthRefusal =
  | "RESULT_AUTH_MISSING"
  | "RESULT_KEY_UNKNOWN"
  | "RESULT_TIMESTAMP_INVALID"
  | "RESULT_SIGNATURE_INVALID"

export type AnalysisResultAuthDecision =
  | { ok: true; keyId: string; nonce: string }
  | { ok: false; refusal: AnalysisResultAuthRefusal }

/**
 * `QUOTE_ANALYSIS_RESULT_KEYS` is `kid=secret[,kid=secret]`. Two entries are how
 * a key rotates without an outage. Issues name the key id and the rule and
 * never the value.
 */
export function resolveAnalysisResultKeyring(
  source: NodeJS.ProcessEnv = process.env,
): ResultKeyring {
  const raw = source.QUOTE_ANALYSIS_RESULT_KEYS?.trim()
  if (!raw || isPlaceholderValue(raw)) {
    throw new Error("MEDIA_NOT_CONFIGURED: missing QUOTE_ANALYSIS_RESULT_KEYS")
  }
  const { keyring, issues } = parseResultKeyring(raw)
  if (issues.length > 0) {
    throw new Error(`MEDIA_NOT_CONFIGURED: invalid QUOTE_ANALYSIS_RESULT_KEYS (${issues.join("; ")})`)
  }
  if (keyring.size === 0) {
    throw new Error("MEDIA_NOT_CONFIGURED: missing QUOTE_ANALYSIS_RESULT_KEYS")
  }
  return keyring
}

/**
 * The parser versions this deployment accepts (§8.7.4 V1).
 *
 * A result names its parser version, and the format of that number is not
 * evidence that the parser is one we shipped: a compromised or half-upgraded
 * supervisor could name a version with known bugs. The allowlist is deployment
 * configuration and fails closed — an unset or empty list refuses every result
 * rather than trusting the document.
 */
export function resolveParserVersions(source: NodeJS.ProcessEnv = process.env): Set<string> {
  const raw = source.QUOTE_PARSER_VERSIONS?.trim()
  if (!raw || isPlaceholderValue(raw)) {
    throw new Error("MEDIA_NOT_CONFIGURED: missing QUOTE_PARSER_VERSIONS")
  }
  const versions = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
  if (versions.length === 0 || versions.some((version) => !VERSION_PATTERN.test(version))) {
    throw new Error("MEDIA_NOT_CONFIGURED: invalid QUOTE_PARSER_VERSIONS")
  }
  return new Set(versions)
}

/** The exact string both sides sign. Newline-separated, prefixed by purpose. */
export function analysisResultSignatureInput(input: {
  keyId: string
  timestamp: string
  nonce: string
  bodySha256: string
}): string {
  return [
    QUOTE_RESULT_SIGNATURE_PREFIX,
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
 * Decide one result. Order is deliberate: presence, then key, then clock, then
 * signature — a caller that does not even name a known key learns nothing about
 * the clock rule. Both digests are 64 lower-case hex characters, so
 * `timingSafeEqual` cannot throw on a length mismatch.
 */
export function verifyAnalysisResultSignature(input: {
  keyring: ResultKeyring
  headers: ResultHeaderBag
  rawBody: Buffer | string | undefined
  now: Date
  toleranceMs?: number
}): AnalysisResultAuthDecision {
  const keyId = firstHeader(input.headers, QUOTE_RESULT_HEADERS.keyId)
  const timestamp = firstHeader(input.headers, QUOTE_RESULT_HEADERS.timestamp)
  const nonce = firstHeader(input.headers, QUOTE_RESULT_HEADERS.nonce)
  const signature = firstHeader(input.headers, QUOTE_RESULT_HEADERS.signature)

  if (!keyId || !timestamp || !nonce || !signature || input.rawBody === undefined) {
    return { ok: false, refusal: "RESULT_AUTH_MISSING" }
  }

  const secret = input.keyring.get(keyId)
  if (!secret) return { ok: false, refusal: "RESULT_KEY_UNKNOWN" }

  if (!TIMESTAMP_PATTERN.test(timestamp) || !NONCE_PATTERN.test(nonce)) {
    return { ok: false, refusal: "RESULT_TIMESTAMP_INVALID" }
  }
  const timestampMs = Number(timestamp)
  if (!Number.isSafeInteger(timestampMs)) {
    return { ok: false, refusal: "RESULT_TIMESTAMP_INVALID" }
  }
  const tolerance = input.toleranceMs ?? QUOTE_RESULT_SIGNATURE_TOLERANCE_MS
  if (Math.abs(input.now.getTime() - timestampMs) > tolerance) {
    return { ok: false, refusal: "RESULT_TIMESTAMP_INVALID" }
  }

  if (!SIGNATURE_PATTERN.test(signature)) {
    return { ok: false, refusal: "RESULT_SIGNATURE_INVALID" }
  }

  const expected = createHmac("sha256", secret)
    .update(
      analysisResultSignatureInput({
        keyId,
        timestamp,
        nonce,
        bodySha256: sha256Hex(input.rawBody),
      }),
    )
    .digest("hex")

  const matches = timingSafeEqual(
    Buffer.from(expected, "utf8"),
    Buffer.from(signature, "utf8"),
  )
  if (!matches) return { ok: false, refusal: "RESULT_SIGNATURE_INVALID" }

  return { ok: true, keyId, nonce }
}

/** The producer half, so tests and the live matrix sign what the worker signs. */
export function signAnalysisResultRequest(input: {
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
      analysisResultSignatureInput({
        keyId: input.keyId,
        timestamp,
        nonce,
        bodySha256: sha256Hex(input.body),
      }),
    )
    .digest("hex")

  return {
    [QUOTE_RESULT_HEADERS.keyId]: input.keyId,
    [QUOTE_RESULT_HEADERS.timestamp]: timestamp,
    [QUOTE_RESULT_HEADERS.nonce]: nonce,
    [QUOTE_RESULT_HEADERS.signature]: signature,
  }
}

/** Structural check the verifier uses to fail with a useful message. */
export function isValidKeyId(value: string): boolean {
  return KEY_ID_PATTERN.test(value)
}
