import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto"

import {
  MEDIA_RESULT_HEADERS,
  MEDIA_RESULT_SIGNATURE_PREFIX,
  MEDIA_RESULT_SIGNATURE_TOLERANCE_MS,
} from "@forma/contracts/commission"

/**
 * Authentication for the private-media worker's result sink (§8.7.3 E9, §9.6).
 *
 * The worker holds no Medusa session, no Admin token and no cookie: it proves
 * itself with a rotating shared secret, and the request carries everything the
 * signature covers. Four properties are load-bearing:
 *
 * 1. **The body is bound to the signature.** The digest is taken over the exact
 *    bytes Medusa received (`req.rawBody`, which the framework's JSON parser
 *    keeps), not over a re-serialised object. Key order is therefore irrelevant
 *    and an intercepted body cannot be altered while keeping the signature.
 * 2. **The clock is bounded.** A request older (or newer) than five minutes is
 *    refused, so a captured request does not stay useful.
 * 3. **A nonce is single-use** (claimed by the route in Redis), so a replay
 *    inside the window is refused rather than applied twice.
 * 4. **The comparison is constant-time.** A digest is compared with
 *    `timingSafeEqual`; the request never says which half was wrong.
 *
 * Pure on purpose: no `req`, no `process.env`, no Redis. The route collects the
 * headers and the raw body, this module decides, and `result-sink` tests both
 * the accept and the refusal cases without a server.
 */

const KEY_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/
const NONCE_PATTERN = /^[a-f0-9]{32}$/
const SIGNATURE_PATTERN = /^[a-f0-9]{64}$/
const TIMESTAMP_PATTERN = /^\d{1,15}$/
const MIN_SECRET_LENGTH = 32

export type ResultKeyring = ReadonlyMap<string, string>

export type ResultHeaderBag = Record<string, string | string[] | undefined>

export type ResultAuthRefusal =
  | "RESULT_AUTH_MISSING"
  | "RESULT_KEY_UNKNOWN"
  | "RESULT_TIMESTAMP_INVALID"
  | "RESULT_SIGNATURE_INVALID"

export type ResultAuthDecision =
  | { ok: true; keyId: string; nonce: string }
  | { ok: false; refusal: ResultAuthRefusal }

/**
 * `MEDIA_RESULT_KEYS` is `kid=secret[,kid=secret]`. Two entries are how a key
 * rotates without an outage: publish the new pair beside the old one, move the
 * worker, then drop the old entry.
 *
 * Issues name the key id and the rule and never the value.
 */
export function parseResultKeyring(raw: string | null | undefined): {
  keyring: ResultKeyring
  issues: string[]
} {
  const keyring = new Map<string, string>()
  const issues: string[] = []

  for (const pair of (raw ?? "").split(",")) {
    const entry = pair.trim()
    if (entry === "") continue

    const separator = entry.indexOf("=")
    if (separator <= 0) {
      issues.push("MEDIA_RESULT_KEYS: every entry must be kid=secret")
      continue
    }

    const keyId = entry.slice(0, separator).trim()
    const secret = entry.slice(separator + 1).trim()
    if (!KEY_ID_PATTERN.test(keyId)) {
      issues.push(`${keyId || "(empty id)"}: key id must be 1-32 of A-Za-z0-9_-`)
      continue
    }
    if (secret.length < MIN_SECRET_LENGTH || /\s/.test(secret)) {
      issues.push(`${keyId}: secret must be at least ${MIN_SECRET_LENGTH} characters with no whitespace`)
      continue
    }
    if (keyring.has(keyId)) {
      issues.push(`${keyId}: duplicate key id`)
      continue
    }
    keyring.set(keyId, secret)
  }

  return { keyring, issues }
}

/** The exact string both sides sign. Newline-separated, prefixed by purpose. */
export function resultSignatureInput(input: {
  keyId: string
  timestamp: string
  nonce: string
  bodySha256: string
}): string {
  return [
    MEDIA_RESULT_SIGNATURE_PREFIX,
    input.keyId,
    input.timestamp,
    input.nonce,
    input.bodySha256,
  ].join("\n")
}

export function sha256Hex(body: Buffer | string): string {
  return createHash("sha256").update(body).digest("hex")
}

export function computeResultSignature(secret: string, input: string): string {
  return createHmac("sha256", secret).update(input).digest("hex")
}

function firstHeader(headers: ResultHeaderBag, name: string): string | null {
  const value = headers[name]
  const single = Array.isArray(value) ? value[0] : value
  return typeof single === "string" && single.length > 0 ? single : null
}

/**
 * Decide one request. Order is deliberate: presence, then key, then clock, then
 * signature — a caller that does not even name a known key learns nothing about
 * the clock rule.
 */
export function verifyResultSignature(input: {
  keyring: ResultKeyring
  headers: ResultHeaderBag
  rawBody: Buffer | string | undefined
  now: Date
}): ResultAuthDecision {
  const keyId = firstHeader(input.headers, MEDIA_RESULT_HEADERS.keyId)
  const timestamp = firstHeader(input.headers, MEDIA_RESULT_HEADERS.timestamp)
  const nonce = firstHeader(input.headers, MEDIA_RESULT_HEADERS.nonce)
  const signature = firstHeader(input.headers, MEDIA_RESULT_HEADERS.signature)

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
  if (Math.abs(input.now.getTime() - timestampMs) > MEDIA_RESULT_SIGNATURE_TOLERANCE_MS) {
    return { ok: false, refusal: "RESULT_TIMESTAMP_INVALID" }
  }

  if (!SIGNATURE_PATTERN.test(signature)) {
    return { ok: false, refusal: "RESULT_SIGNATURE_INVALID" }
  }

  const expected = computeResultSignature(
    secret,
    resultSignatureInput({
      keyId,
      timestamp,
      nonce,
      bodySha256: sha256Hex(input.rawBody),
    })
  )

  // Both are 64 lower-case hex characters, so the buffers are the same width
  // and `timingSafeEqual` cannot throw on a length mismatch.
  const matches = timingSafeEqual(Buffer.from(expected, "utf8"), Buffer.from(signature, "utf8"))
  if (!matches) return { ok: false, refusal: "RESULT_SIGNATURE_INVALID" }

  return { ok: true, keyId, nonce }
}

/**
 * The producer half, used by tests and by the live verification matrix so the
 * verifier signs exactly what the worker signs. A fresh nonce per call.
 */
export function signResultRequest(input: {
  keyId: string
  secret: string
  body: string
  now?: Date
  nonce?: string
}): Record<string, string> {
  const timestamp = String((input.now ?? new Date()).getTime())
  const nonce = input.nonce ?? randomBytes(16).toString("hex")
  const signature = computeResultSignature(
    input.secret,
    resultSignatureInput({
      keyId: input.keyId,
      timestamp,
      nonce,
      bodySha256: sha256Hex(input.body),
    })
  )

  return {
    [MEDIA_RESULT_HEADERS.keyId]: input.keyId,
    [MEDIA_RESULT_HEADERS.timestamp]: timestamp,
    [MEDIA_RESULT_HEADERS.nonce]: nonce,
    [MEDIA_RESULT_HEADERS.signature]: signature,
  }
}
