import { MedusaError } from "@medusajs/framework/utils"

/**
 * The customer's daily private-storage budget (§8.7.3 I).
 *
 * 500 MiB and 40 objects per customer per UTC day, counted from the asset rows
 * the customer's own commissions own. Exceeding it answers `429 QUOTA_EXCEEDED`
 * with the reset time, which is why the decision lives here as a pure function:
 * the number, the window and the refusal wording are one thing to test, and the
 * workflow only asks whether the claim still fits.
 *
 * The window is UTC midnight rather than a rolling 24 hours on purpose. A quota
 * that "resets" at a time the customer can see and predict is supportable in a
 * conversation; a rolling window is not ("it should have reset by now").
 *
 * A row counted here is charged at `byte_size ?? claimed_byte_size`: a finalize
 * that never ran still reserved the bytes, and a rejected file still travelled
 * over the wire.
 */

export const DAILY_STORAGE_BYTE_QUOTA = 500 * 1024 * 1024
export const DAILY_OBJECT_QUOTA = 40

export type UploadUsage = {
  /** Assets created since the window opened, whatever their state. */
  objects: number
  bytes: number
}

export type UploadQuotaRefusal = {
  allowed: false
  code: "QUOTA_EXCEEDED"
  /** The instant the window resets (next UTC midnight), ISO-8601. */
  reset_at: string
  /** Whole seconds until `reset_at`, at least 1. */
  retry_after_seconds: number
  /** Which budget ran out; both are checked, and either is enough. */
  limit: "bytes" | "objects" | "bytes_and_objects"
}

export type UploadQuotaDecision =
  | {
      allowed: true
      remaining_bytes: number
      remaining_objects: number
      window_start: string
    }
  | UploadQuotaRefusal

/** The UTC midnight that opened the current day. */
export function quotaWindowStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
}

/** The following UTC midnight. */
export function quotaResetAt(now: Date): Date {
  const start = quotaWindowStart(now)
  return new Date(start.getTime() + 24 * 60 * 60 * 1000)
}

export function decideUploadQuota(input: {
  usage: UploadUsage
  /** The bytes this intent would claim. */
  requested_bytes: number
  now: Date
}): UploadQuotaDecision {
  const usage = {
    objects: Number.isFinite(input.usage.objects) ? Math.max(0, Math.trunc(input.usage.objects)) : 0,
    bytes: Number.isFinite(input.usage.bytes) ? Math.max(0, Math.trunc(input.usage.bytes)) : 0,
  }
  const requested = Number.isFinite(input.requested_bytes)
    ? Math.max(0, Math.trunc(input.requested_bytes))
    : 0

  const remainingBytes = DAILY_STORAGE_BYTE_QUOTA - usage.bytes
  const remainingObjects = DAILY_OBJECT_QUOTA - usage.objects

  const bytesBlocked = remainingBytes < requested
  // The intent itself is the 41st object: a zero-byte request still needs a slot.
  const objectsBlocked = remainingObjects < 1

  if (!bytesBlocked && !objectsBlocked) {
    return {
      allowed: true,
      remaining_bytes: Math.max(0, remainingBytes - requested),
      remaining_objects: Math.max(0, remainingObjects - 1),
      window_start: quotaWindowStart(input.now).toISOString(),
    }
  }

  const resetAt = quotaResetAt(input.now)
  return {
    allowed: false,
    code: "QUOTA_EXCEEDED",
    reset_at: resetAt.toISOString(),
    retry_after_seconds: Math.max(1, Math.ceil((resetAt.getTime() - input.now.getTime()) / 1000)),
    limit: bytesBlocked && objectsBlocked ? "bytes_and_objects" : bytesBlocked ? "bytes" : "objects",
  }
}

/**
 * The refusal as a Medusa-coded error.
 *
 * The `rate_limited` type is what `lib/commissions/http.ts` maps to 429; the
 * reset time rides along as a property so the route can set `Retry-After`
 * without re-deriving the window from the message.
 */
export function quotaExceeded(refusal: UploadQuotaRefusal): MedusaError {
  const error = new MedusaError(MedusaError.Types.NOT_ALLOWED, refusal.code)
  // `MedusaError` is structural here (see the error boundary): the extra fields
  // are read by key, never by instance.
  ;(error as MedusaError & { type: string }).type = "rate_limited"
  ;(error as MedusaError & { retry_after_seconds?: number }).retry_after_seconds =
    refusal.retry_after_seconds
  ;(error as MedusaError & { reset_at?: string }).reset_at = refusal.reset_at
  return error
}
