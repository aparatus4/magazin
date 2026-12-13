import { MedusaError } from "@medusajs/framework/utils"

/**
 * Cloudflare Turnstile on commission creation for brand-new accounts (§8.7.3 I).
 *
 * The rule is deliberately narrow: an account younger than 24 hours must solve a
 * challenge, an older one does not. That is the window a script can actually
 * exploit — a throwaway signup that immediately posts briefs — without putting a
 * challenge in front of every returning customer.
 *
 * Three properties matter and are pinned by unit tests:
 *
 * 1. **Not configured is not silently permissive in production.** `verify:env`
 *    requires the secret there; in development the gate reports `not_configured`
 *    and the route logs it once, so a local checkout keeps working.
 * 2. **Cloudflare's own errors fail closed.** A timeout, a 5xx or a malformed
 *    body is `TURNSTILE_UNAVAILABLE` (503), never "allowed".
 * 3. **The token is verified server-side only.** A missing token is `400
 *    TURNSTILE_REQUIRED`, a rejected one is `403 TURNSTILE_FAILED`; neither
 *    reveals why the challenge failed.
 */

export const TURNSTILE_NEW_ACCOUNT_WINDOW_MS = 24 * 60 * 60 * 1000
export const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify"
const VERIFY_TIMEOUT_MS = 5_000

export type TurnstileGate =
  | { required: false; reason: "not_configured" | "account_older_than_window" }
  | { required: true }

export function turnstileGate(input: {
  secret: string | undefined
  customerCreatedAt: Date | null
  now: Date
}): TurnstileGate {
  if (!input.secret || input.secret.trim() === "") {
    return { required: false, reason: "not_configured" }
  }
  if (!input.customerCreatedAt) {
    // An account whose creation time we cannot read is treated as new: the
    // challenge is cheap, and the alternative is a silent bypass.
    return { required: true }
  }
  const age = input.now.getTime() - input.customerCreatedAt.getTime()
  // Exactly 24 hours is old enough: "younger than 24 h" is the challenged set.
  if (age >= TURNSTILE_NEW_ACCOUNT_WINDOW_MS) {
    return { required: false, reason: "account_older_than_window" }
  }
  return { required: true }
}

export type TurnstileRefusalCode =
  | "TURNSTILE_REQUIRED"
  | "TURNSTILE_FAILED"
  | "TURNSTILE_UNAVAILABLE"

export type TurnstileVerification =
  | { ok: true; skipped: true; reason: "not_configured" | "account_older_than_window" }
  | { ok: true; skipped: false }
  | { ok: false; code: TurnstileRefusalCode }

type SiteverifyResponse = {
  success?: unknown
  "error-codes"?: unknown
}

/**
 * Verify one token. `fetchImpl` is a seam for the unit tests; the runtime uses
 * the global fetch. The response body is read for `success` only — the error
 * codes are Cloudflare's diagnosis, not something a customer or a log needs.
 */
export async function verifyTurnstileToken(input: {
  secret: string
  token: string | null
  remoteIp?: string | null
  fetchImpl?: typeof fetch
  now?: Date
}): Promise<TurnstileVerification> {
  if (!input.token || input.token.trim() === "") {
    return { ok: false, code: "TURNSTILE_REQUIRED" }
  }

  const body = new URLSearchParams({ secret: input.secret, response: input.token })
  if (input.remoteIp) body.set("remoteip", input.remoteIp)

  try {
    const response = await (input.fetchImpl ?? fetch)(TURNSTILE_VERIFY_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
    })
    if (!response.ok) return { ok: false, code: "TURNSTILE_UNAVAILABLE" }
    const parsed = (await response.json()) as SiteverifyResponse
    return parsed.success === true ? { ok: true, skipped: false } : { ok: false, code: "TURNSTILE_FAILED" }
  } catch {
    // A timeout, a DNS failure or an unparseable body: our dependency is down,
    // and "down" must not mean "unprotected".
    return { ok: false, code: "TURNSTILE_UNAVAILABLE" }
  }
}

/** The refusal as the shared error boundary understands it. */
export function turnstileError(code: TurnstileRefusalCode): MedusaError {
  if (code === "TURNSTILE_REQUIRED") {
    return new MedusaError(MedusaError.Types.INVALID_DATA, code)
  }
  if (code === "TURNSTILE_FAILED") {
    return new MedusaError(MedusaError.Types.FORBIDDEN, code)
  }
  // Medusa has no 503 type; the boundary reads `type` structurally, so this is
  // the same "our dependency is down" answer the media routes already give.
  const error = new MedusaError(MedusaError.Types.NOT_ALLOWED, code)
  ;(error as MedusaError & { type: string }).type = "service_unavailable"
  return error
}
