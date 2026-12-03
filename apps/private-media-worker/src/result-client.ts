import { createHash, createHmac, randomBytes } from "node:crypto"

import type { MediaResult } from "./result.ts"

/**
 * Delivery of one result document to Medusa's internal sink (§8.7.3 E9).
 *
 * The worker cannot read Medusa, has no Medusa credential and never sees a
 * bucket key: it signs the exact bytes it sends and drops the response. Four
 * rules make that safe and useful:
 *
 * 1. **Sign the bytes, not the object.** The digest is taken over the serialised
 *    body that goes on the wire, so Medusa can verify `req.rawBody` without
 *    re-serialising anything.
 * 2. **A fresh nonce per attempt.** Medusa claims each nonce once; retrying a
 *    request whose response was lost must therefore be signed again, not
 *    replayed verbatim.
 * 3. **`409 RESULT_REPLAYED` is success.** It means an earlier attempt landed and
 *    the answer was lost — exactly the case retries exist for.
 * 4. **A 4xx is final.** A bad signature, an unknown asset or a stale state will
 *    fail identically forever, so the job fails loudly instead of burning the
 *    queue with retries. A 5xx or a network error is retried here, briefly.
 *
 * The header names and the signed string are duplicated from
 * `@forma/contracts/commission` on purpose: this image ships without the
 * workspace packages. A drift is caught by the contracts test fixture and by the
 * live HTTP matrix, not by an import.
 */

export const RESULT_HEADERS = {
  keyId: "x-forma-key-id",
  timestamp: "x-forma-timestamp",
  nonce: "x-forma-nonce",
  signature: "x-forma-signature",
} as const

/** Must match `MEDIA_RESULT_SIGNATURE_PREFIX` in the contracts package. */
export const RESULT_SIGNATURE_PREFIX = "forma-media-result.v1"

export type ResultDeliveryConfig = {
  url: string
  keyId: string
  secret: string
  timeoutMs?: number
}

export type ResultDeliveryDeps = {
  fetchImpl?: typeof fetch
  now?: () => Date
  nonce?: () => string
  sleep?: (ms: number) => Promise<void>
  /** Attempts for a transient failure (network, timeout, 5xx). */
  attempts?: number
}

export type ResultDeliveryOutcome = {
  status: number
  /** True when Medusa said the result had already been applied. */
  replayed: boolean
}

export class ResultDeliveryError extends Error {
  readonly status: number | null
  readonly code: string
  readonly retryable: boolean

  constructor(input: { status: number | null; code: string; retryable: boolean }) {
    super(`result delivery failed: ${input.code}`)
    this.name = "ResultDeliveryError"
    this.status = input.status
    this.code = input.code
    this.retryable = input.retryable
  }
}

const DEFAULT_TIMEOUT_MS = 10_000
const DEFAULT_ATTEMPTS = 3
const RETRY_DELAYS_MS = [250, 1_000]

function sha256Hex(body: string): string {
  return createHash("sha256").update(body).digest("hex")
}

/** Same newline-separated string the Medusa verifier rebuilds. */
export function signatureInput(input: {
  keyId: string
  timestamp: string
  nonce: string
  bodySha256: string
}): string {
  return [
    RESULT_SIGNATURE_PREFIX,
    input.keyId,
    input.timestamp,
    input.nonce,
    input.bodySha256,
  ].join("\n")
}

export function signResultBody(input: {
  keyId: string
  secret: string
  body: string
  timestamp: string
  nonce: string
}): string {
  return createHmac("sha256", input.secret)
    .update(
      signatureInput({
        keyId: input.keyId,
        timestamp: input.timestamp,
        nonce: input.nonce,
        bodySha256: sha256Hex(input.body),
      })
    )
    .digest("hex")
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** The code Medusa answered, or a stable local code when the body is unreadable. */
async function refusalCode(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json()
    if (typeof body === "object" && body !== null) {
      const code = (body as { code?: unknown }).code
      if (typeof code === "string" && /^[A-Z0-9_]{3,64}$/.test(code)) return code
    }
  } catch {
    // Fall through to the status-only code.
  }
  return `HTTP_${response.status}`
}

export function createResultClient(
  config: ResultDeliveryConfig,
  deps: ResultDeliveryDeps = {}
): { deliver: (result: MediaResult) => Promise<ResultDeliveryOutcome> } {
  const fetchImpl = deps.fetchImpl ?? fetch
  const now = deps.now ?? (() => new Date())
  const nonce = deps.nonce ?? (() => randomBytes(16).toString("hex"))
  const sleep = deps.sleep ?? defaultSleep
  const attempts = Math.max(1, deps.attempts ?? DEFAULT_ATTEMPTS)
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS

  return {
    async deliver(result) {
      // Serialised once and signed as bytes: `JSON.stringify` of the validated
      // result, which Medusa parses back into an equal document.
      const body = JSON.stringify(result)

      for (let attempt = 1; attempt <= attempts; attempt += 1) {
        const timestamp = String(now().getTime())
        const nonceValue = nonce()
        const signature = signResultBody({
          keyId: config.keyId,
          secret: config.secret,
          body,
          timestamp,
          nonce: nonceValue,
        })

        try {
          const response = await fetchImpl(config.url, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              [RESULT_HEADERS.keyId]: config.keyId,
              [RESULT_HEADERS.timestamp]: timestamp,
              [RESULT_HEADERS.nonce]: nonceValue,
              [RESULT_HEADERS.signature]: signature,
            },
            body,
            signal: AbortSignal.timeout(timeoutMs),
          })

          if (response.ok) {
            return { status: response.status, replayed: false }
          }

          const code = await refusalCode(response)
          if (response.status === 409 && code === "RESULT_REPLAYED") {
            return { status: response.status, replayed: true }
          }

          const retryable = response.status >= 500
          if (!retryable) {
            throw new ResultDeliveryError({ status: response.status, code, retryable: false })
          }
          if (attempt === attempts) {
            throw new ResultDeliveryError({ status: response.status, code, retryable: true })
          }
        } catch (error) {
          if (error instanceof ResultDeliveryError) {
            if (!error.retryable) throw error
            if (attempt === attempts) throw error
          } else if (attempt === attempts) {
            // Network failure or the timeout abort: the name is the only safe
            // detail — a URL can carry a query signature.
            throw new ResultDeliveryError({
              status: null,
              code: error instanceof Error ? error.name : "DELIVERY_FAILED",
              retryable: true,
            })
          }
        }

        await sleep(RETRY_DELAYS_MS[Math.min(attempt - 1, RETRY_DELAYS_MS.length - 1)]!)
      }

      // Unreachable: the loop either returns or throws on its last attempt.
      throw new ResultDeliveryError({ status: null, code: "DELIVERY_FAILED", retryable: true })
    },
  }
}
