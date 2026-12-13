import { createHash, createHmac, randomBytes } from "node:crypto"

import type { MeshAnalysisResult } from "./mesh-result.ts"
import type { MediaResult } from "./result.ts"

/**
 * Delivery of one result document to Medusa's internal sinks (§8.7.3 E9,
 * §9.7 items 2567/2590).
 *
 * Three surfaces share this transport: the media result sink, the quote
 * analysis result sink and the quote analysis-failure report. Each signs the
 * exact bytes it sends with its **own** purpose prefix and its own keyring, so
 * one credential can never satisfy another route. Four rules make the transport
 * safe and useful:
 *
 * 1. **Sign the bytes, not the object.** The digest is taken over the serialised
 *    body that goes on the wire, so Medusa can verify `req.rawBody` without
 *    re-serialising anything.
 * 2. **A fresh nonce per attempt.** Medusa claims each nonce once; retrying a
 *    request whose response was lost must therefore be signed again, not
 *    replayed verbatim.
 * 3. **A recorded replay is success.** `409` with the route's own replay code
 *    means an earlier attempt landed and the answer was lost — exactly the case
 *    retries exist for.
 * 4. **A 4xx is final.** A bad signature, an unknown asset or a stale state will
 *    fail identically forever, so the job fails loudly instead of burning the
 *    queue with retries. A 5xx or a network error is retried here, briefly.
 *
 * The header names and the signed string are duplicated from
 * `@forma/contracts` on purpose: this image ships without the workspace
 * packages. A drift is caught by the contracts test fixture and by the live
 * HTTP matrix, not by an import.
 */

export const RESULT_HEADERS = {
  keyId: "x-forma-key-id",
  timestamp: "x-forma-timestamp",
  nonce: "x-forma-nonce",
  signature: "x-forma-signature",
} as const

/** Must match `MEDIA_RESULT_SIGNATURE_PREFIX` in the contracts package. */
export const RESULT_SIGNATURE_PREFIX = "forma-media-result.v1"
/** Must match `QUOTE_RESULT_SIGNATURE_PREFIX`. */
export const QUOTE_RESULT_SIGNATURE_PREFIX = "forma-quote-analysis-result.v1"
/** Must match `QUOTE_FAILURE_SIGNATURE_PREFIX`. */
export const QUOTE_FAILURE_SIGNATURE_PREFIX = "forma-quote-analysis-failure.v1"

/** The codes each sink answers when it has already applied this document. */
export const MEDIA_REPLAY_CODE = "RESULT_REPLAYED"
export const QUOTE_RESULT_REPLAY_CODE = "RESULT_REPLAYED"
export const QUOTE_FAILURE_REPLAY_CODE = "FAILURE_REPLAYED"

/** The fixed four-code vocabulary (`QUOTE_ANALYSIS_FAILURE_CODES`). */
export type QuoteAnalysisFailureCode =
  | "timeout"
  | "sandbox_exit"
  | "resource_limit"
  | "transient_parser_error"

export type QuoteAnalysisFailure = {
  job_id: string
  asset_id: string
  spec_revision: number
  failure_code: QuoteAnalysisFailureCode
}

export type ResultDeliveryConfig = {
  url: string
  keyId: string
  secret: string
  timeoutMs?: number
}

export type SignedDeliveryConfig = ResultDeliveryConfig & {
  /** The purpose prefix that makes this credential route-specific. */
  prefix: string
  /** The coded 409 the sink answers for an already-applied document. */
  replayCode: string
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
  /** Defaults to the media prefix so the existing media contract is untouched. */
  prefix?: string
}): string {
  return [
    input.prefix ?? RESULT_SIGNATURE_PREFIX,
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
  prefix?: string
}): string {
  return createHmac("sha256", input.secret)
    .update(
      signatureInput({
        keyId: input.keyId,
        timestamp: input.timestamp,
        nonce: input.nonce,
        bodySha256: sha256Hex(input.body),
        prefix: input.prefix,
      }),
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

/**
 * One signed POST, retried only for transient failures.
 *
 * Exported so each sink builds on one implementation instead of a second copy
 * of the retry loop. The document is serialised once and signed as bytes.
 */
export function createSignedDelivery(
  config: SignedDeliveryConfig,
  deps: ResultDeliveryDeps = {},
): { deliver: (document: unknown) => Promise<ResultDeliveryOutcome> } {
  const fetchImpl = deps.fetchImpl ?? fetch
  const now = deps.now ?? (() => new Date())
  const nonce = deps.nonce ?? (() => randomBytes(16).toString("hex"))
  const sleep = deps.sleep ?? defaultSleep
  const attempts = Math.max(1, deps.attempts ?? DEFAULT_ATTEMPTS)
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS

  return {
    async deliver(document) {
      const body = JSON.stringify(document)

      for (let attempt = 1; attempt <= attempts; attempt += 1) {
        const timestamp = String(now().getTime())
        const nonceValue = nonce()
        const signature = signResultBody({
          keyId: config.keyId,
          secret: config.secret,
          body,
          timestamp,
          nonce: nonceValue,
          prefix: config.prefix,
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
          if (response.status === 409 && code === config.replayCode) {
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

/** The media sink (`/internal/custom/media/results`). */
export function createResultClient(
  config: ResultDeliveryConfig,
  deps: ResultDeliveryDeps = {},
): { deliver: (result: MediaResult) => Promise<ResultDeliveryOutcome> } {
  const delivery = createSignedDelivery(
    { ...config, prefix: RESULT_SIGNATURE_PREFIX, replayCode: MEDIA_REPLAY_CODE },
    deps,
  )
  return { deliver: (result) => delivery.deliver(result) }
}

/** The mesh-analysis sink (`/internal/custom/quotes/analysis-results`, 2590). */
export function createQuoteResultClient(
  config: ResultDeliveryConfig,
  deps: ResultDeliveryDeps = {},
): { deliver: (result: MeshAnalysisResult) => Promise<ResultDeliveryOutcome> } {
  const delivery = createSignedDelivery(
    { ...config, prefix: QUOTE_RESULT_SIGNATURE_PREFIX, replayCode: QUOTE_RESULT_REPLAY_CODE },
    deps,
  )
  return { deliver: (result) => delivery.deliver(result) }
}

/** The analysis-failure sink (`/internal/custom/quotes/analysis-failures`). */
export function createQuoteFailureClient(
  config: ResultDeliveryConfig,
  deps: ResultDeliveryDeps = {},
): { report: (failure: QuoteAnalysisFailure) => Promise<ResultDeliveryOutcome> } {
  const delivery = createSignedDelivery(
    { ...config, prefix: QUOTE_FAILURE_SIGNATURE_PREFIX, replayCode: QUOTE_FAILURE_REPLAY_CODE },
    deps,
  )
  return { report: (failure) => delivery.deliver(failure) }
}
