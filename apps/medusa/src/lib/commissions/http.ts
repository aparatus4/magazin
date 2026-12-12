import type { AuthContext, MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"

import type { CommissionActor } from "../../modules/commissions/service"

/**
 * The one error boundary every customer commission route shares.
 *
 * `workflow.run()` rejects with a plain object, not an `Error` instance, so this
 * mapper reads `type`/`message`/`code` structurally and never uses
 * `instanceof` and never the resolved `errors[]` array.
 *
 * The routes answer the error themselves instead of handing it to Medusa's
 * handler: that handler rewrites every `conflict` message into a generic
 * sentence, which would erase the stable refusal codes the clients assert on
 * (`STALE_STATE`, `ILLEGAL_TRANSITION a>b`, `UPLOAD_NOT_ALLOWED_IN_SHIPPED`).
 * The status table is deliberately the same one Medusa uses.
 *
 * Only `{ type, code, message }` ever leaves this helper: no stack, file path,
 * object key, token, signed URL or upstream payload, and an unrecognised error
 * becomes a generic 500 body.
 */

/** Same table Medusa's handler uses; a Map keeps prototype keys out of it. */
const STATUS_BY_TYPE: ReadonlyMap<string, number> = new Map([
  ["not_found", 404],
  ["conflict", 409],
  ["unauthorized", 401],
  ["forbidden", 403],
  ["not_allowed", 400],
  ["invalid_data", 400],
  // The daily storage quota (§8.7.3 I) is a rate limit, not a bad request: the
  // same request will succeed after the window resets, and the client is told
  // when. No Medusa error type means this, so the quota module sets it.
  ["rate_limited", 429],
  // An optional dependency that must fail closed (Turnstile's siteverify).
  ["service_unavailable", 503],
])

export type CommissionErrorBody = {
  type: string
  code: string
  message: string
  /** Present only for a 429: the instant the quota window resets, ISO-8601. */
  reset_at?: string
}

const INTERNAL_ERROR: CommissionErrorBody = {
  type: "internal_error",
  code: "INTERNAL_ERROR",
  message: "An unexpected error occurred",
}

type CodedError = {
  type: string
  message: string
  code: unknown
  /** Seconds until the caller may retry (a quota refusal). */
  retry_after_seconds?: unknown
  reset_at?: unknown
}

/** Structural read of the Medusa-shaped rejection object. */
function asCodedError(error: unknown): CodedError | null {
  if (typeof error !== "object" || error === null) return null
  const candidate = error as Record<string, unknown>
  if (typeof candidate.type !== "string" || typeof candidate.message !== "string") {
    return null
  }
  if (candidate.message.length === 0) return null
  return {
    type: candidate.type,
    message: candidate.message,
    code: candidate.code,
    retry_after_seconds: candidate.retry_after_seconds,
    reset_at: candidate.reset_at,
  }
}

export function isCodedErrorOfType(error: unknown, type: string): boolean {
  const coded = asCodedError(error)
  return coded !== null && coded.type === type
}

/**
 * Map one failure to a status and the real coded message. `code` falls back to
 * the message because our refusals carry the stable code as the message.
 */
export function sendCommissionError(res: MedusaResponse, error: unknown): void {
  const coded = asCodedError(error)

  // A missing or placeholder private-storage configuration is a deployment gap,
  // not the caller's mistake: it answers 503 with one stable code and none of the
  // detail (which names env variables). The Staff preview route already does
  // this; the customer upload routes get the same answer through here.
  if (coded && coded.message.startsWith("MEDIA_NOT_CONFIGURED")) {
    res.status(503).json({
      type: "service_unavailable",
      code: "MEDIA_NOT_CONFIGURED",
      message: "MEDIA_NOT_CONFIGURED",
    } satisfies CommissionErrorBody)
    return
  }

  const status = coded ? STATUS_BY_TYPE.get(coded.type) : undefined
  if (!coded || status === undefined) {
    res.status(500).json(INTERNAL_ERROR)
    return
  }
  const code =
    typeof coded.code === "string" && coded.code.length > 0
      ? coded.code
      : coded.message
  const body: CommissionErrorBody = {
    type: coded.type,
    code,
    message: coded.message,
  }

  // A quota refusal carries its own retry hint; everything else has none.
  if (status === 429) {
    const retryAfter =
      typeof coded.retry_after_seconds === "number" && coded.retry_after_seconds > 0
        ? Math.ceil(coded.retry_after_seconds)
        : 60
    res.setHeader("Retry-After", String(retryAfter))
    if (typeof coded.reset_at === "string" && coded.reset_at.length > 0) {
      body.reset_at = coded.reset_at
    }
  }

  res.status(status).json(body)
}

/**
 * The uniform 404 for both a missing commission and a foreign one, so the
 * endpoint cannot be used to probe ids. The message text is the same one
 * `assertUploadAllowed` throws for a foreign owner.
 */
export function commissionNotFound(): MedusaError {
  return new MedusaError(MedusaError.Types.NOT_FOUND, "COMMISSION_NOT_FOUND")
}

/**
 * The same uniform 404 for a charge, used by the Admin mismatch route: a charge
 * from another commission and a missing one answer identically, so charge ids
 * cannot be probed.
 */
export function chargeNotFound(): MedusaError {
  return new MedusaError(MedusaError.Types.NOT_FOUND, "CHARGE_NOT_FOUND")
}

/**
 * A Store route's request carries an optional `auth_context`; `MedusaRequest`
 * itself does not declare it, so the intersection names the real shape.
 */
export type CommissionStoreRequest = MedusaRequest & { auth_context?: AuthContext }

/**
 * The actor is always derived from the request context, never from a body.
 * `auth_context` is optional: a request can be rejected before authentication,
 * so this is the handler-level backstop behind `authenticate("customer")`.
 */
export function requireCustomerActor(req: CommissionStoreRequest): {
  actor: CommissionActor
  customerId: string
} {
  const auth = req.auth_context
  if (!auth || auth.actor_type !== "customer" || !auth.actor_id) {
    throw new MedusaError(MedusaError.Types.UNAUTHORIZED, "AUTHENTICATION_REQUIRED")
  }
  return {
    actor: { kind: "customer", id: auth.actor_id, roles: [] },
    customerId: auth.actor_id,
  }
}
