import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { createHash } from "node:crypto"

import { clientAddressKey } from "./policy"
import { takeTokens } from "./store"

/**
 * Rate limits for the framework's own credential endpoints (§8.7.3 I).
 *
 * Every custom family in this app has a token bucket; `/auth/*` is Medusa's, and
 * Medusa ships no lockout, no backoff and no failure counter. On a public origin
 * that left two doors unguarded: `POST /auth/user/emailpass` accepts unlimited
 * password guesses against a staff account, and `POST /auth/customer/emailpass`
 * accepts unlimited guesses against every customer — credential stuffing against
 * a shop that holds addresses, phone numbers and order history.
 *
 * The budgets are shaped by what the attack and the legitimate user look like:
 *
 * - **Per identity (the email being attempted) is the real control.** Ten tries
 *   an hour against one address is far more than a person needs (a wrong password
 *   is retried twice, not ten times) and it caps a spraying run per account
 *   regardless of how many addresses the attacker rotates.
 * - **Per address is deliberately loose.** A studio, an office or a Romanian
 *   mobile carrier puts many people behind one address; a tight IP budget would
 *   lock out the shop's own staff or a whole CGNAT pool, which is the classic way
 *   a rate limit becomes an outage. Registration endpoints are tighter because
 *   nothing legitimate creates ten accounts an hour from one address.
 * - **Burst 3-5** covers a double-submitted form and a mistyped password.
 *
 * Keys are hashed and never carry the email or the address in the clear — the
 * same rule the commission family follows, for the same reason (§8.7.3 J: logs
 * and key names must not hold personal data).
 */

const HOUR_MS = 60 * 60 * 1000

export interface AuthRateRule {
  /** Attempts allowed per email address per window. */
  readonly perIdentity: number
  /** Attempts allowed per network address per window. */
  readonly perIp: number
  /** How many may arrive back to back before the refill decides. */
  readonly burst: number
  readonly windowMs: number
}

export const AUTH_RATE_LIMITS = {
  // Burst 5 on the two login buckets: three fat-fingered passwords inside a
  // minute is a person, not an attack, and a lockout that a human can trigger by
  // mistyping is worse than the guesses it prevents. The per-email cap is what
  // makes a spraying run pointless.
  "auth:login-user": { perIdentity: 10, perIp: 40, burst: 5, windowMs: HOUR_MS },
  "auth:login-customer": { perIdentity: 10, perIp: 60, burst: 5, windowMs: HOUR_MS },
  "auth:register-user": { perIdentity: 5, perIp: 20, burst: 3, windowMs: HOUR_MS },
  "auth:register-customer": { perIdentity: 5, perIp: 20, burst: 3, windowMs: HOUR_MS },
  "auth:reset": { perIdentity: 5, perIp: 20, burst: 2, windowMs: HOUR_MS },
} as const satisfies Record<string, AuthRateRule>

export type AuthRateBucket = keyof typeof AUTH_RATE_LIMITS

const AUTH_BUCKET_PATTERNS: ReadonlyArray<{
  pattern: RegExp
  bucket: AuthRateBucket
}> = [
  // Provider-qualified credential routes first. Medusa 2.23 registers
  // `/auth/:actor_type/:auth_provider/{register,reset-password,update}`, so the
  // real paths carry the provider — `/auth/customer/emailpass/reset-password`,
  // not `/auth/customer/reset-password` (a path no route serves). The reset
  // request takes `{ identifier }`, and it is the one unauthenticated endpoint
  // that generates a token and sends mail.
  { pattern: /^\/auth\/user\/[^/]+\/register$/, bucket: "auth:register-user" },
  { pattern: /^\/auth\/customer\/[^/]+\/register$/, bucket: "auth:register-customer" },
  { pattern: /^\/auth\/(?:user|customer)\/[^/]+\/reset-password$/, bucket: "auth:reset" },
  // `update` is token-guarded rather than authenticated, so a leaked or guessed
  // token is spent here; it shares the reset budget.
  { pattern: /^\/auth\/(?:user|customer)\/[^/]+\/update$/, bucket: "auth:reset" },
  // Legacy provider-less forms kept for the storefront's own sign-in action.
  { pattern: /^\/auth\/user\/register$/, bucket: "auth:register-user" },
  { pattern: /^\/auth\/customer\/register$/, bucket: "auth:register-customer" },
  // The bare provider root is the login. `/auth/<actor>/providers` is a GET that
  // lists providers and is not a credential surface.
  { pattern: /^\/auth\/user\/(?!providers$)[^/]+$/, bucket: "auth:login-user" },
  { pattern: /^\/auth\/customer\/(?!providers$)[^/]+$/, bucket: "auth:login-customer" },
]

/** The bucket for a credential path, or null for every other `/auth/*` route. */
export function authBucketFor(path: string): AuthRateBucket | null {
  const normalised = path.split("?")[0].replace(/\/+$/, "").toLowerCase()
  for (const entry of AUTH_BUCKET_PATTERNS) {
    if (entry.pattern.test(normalised)) return entry.bucket
  }
  return null
}

/**
 * A stable, opaque key for the attempted identity.
 *
 * Lower-cased and trimmed first: `Ana@Example.com` and `ana@example.com` reach
 * the same Medusa identity, so they must spend the same budget. Hashed so no
 * key, log line or Redis dump carries an address.
 */
export function authIdentityKey(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 32)
}

type HardenedRequest = MedusaRequest & {
  ip?: string
  originalUrl?: string
  body?: unknown
  headers?: Record<string, string | string[] | undefined>
}

function submittedEmail(req: HardenedRequest): string | null {
  const body = req.body
  if (!body || typeof body !== "object") return null
  // `email` is the emailpass login/register field; `identifier` is what the
  // reset request carries, and it is the identity that gets mailed a token.
  const record = body as { email?: unknown; identifier?: unknown }
  for (const value of [record.email, record.identifier]) {
    if (typeof value === "string" && value.trim().length > 0) return value
  }
  return null
}

/**
 * The guard itself. Shaped like the commission family's so the storefront and
 * the Admin SPA read one error contract: `{ type, code, message }` plus
 * `Retry-After`, answered before the framework's own handler runs.
 *
 * When neither an email nor an address is available there is nothing to key on;
 * the request is passed through rather than refused, because Medusa answers its
 * own validation error and a refusal here would be an unkeyed global bucket
 * (the same mistake the storefront's shared `"unknown"` bucket once made).
 */
export async function authRateLimitGuard(
  req: HardenedRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
): Promise<void> {
  const bucket = authBucketFor(req.originalUrl ?? "")
  if (!bucket) {
    next()
    return
  }

  const rule = AUTH_RATE_LIMITS[bucket]
  const requests: Parameters<typeof takeTokens>[0][number][] = []

  const email = submittedEmail(req)
  if (email) {
    requests.push({
      key: `${bucket}|id:${authIdentityKey(email)}`,
      allowance: rule.perIdentity,
      windowMs: rule.windowMs,
      capacity: rule.burst,
    })
  }

  // The address the guard keys on. `req.ip` is the *last* X-Forwarded-For hop,
  // and behind Cloudflare → Caddy that is the Cloudflare edge, so every visitor
  // of one edge would share a single 40-60/hour budget. `cf-connecting-ip` is
  // written (and overwritten) by the edge and names the visitor; without it the
  // request did not come through Cloudflare and `req.ip` is the peer Caddy saw.
  const edge = req.headers?.["cf-connecting-ip"]
  const forwarded = Array.isArray(edge) ? edge[0] : edge
  const address =
    typeof forwarded === "string" && forwarded.trim().length > 0 && forwarded.trim().length <= 64
      ? forwarded.trim()
      : typeof req.ip === "string" && req.ip.length > 0
        ? req.ip
        : null
  if (address) {
    requests.push({
      key: `${bucket}|ip:${clientAddressKey(address)}`,
      allowance: rule.perIp,
      windowMs: rule.windowMs,
      capacity: rule.burst,
    })
  }

  if (requests.length === 0) {
    next()
    return
  }

  const result = await takeTokens(requests)
  if (result.allowed) {
    next()
    return
  }

  const retryAfterSeconds = Math.max(1, Math.ceil(result.retryAfterMs / 1000))
  res.setHeader("Retry-After", String(retryAfterSeconds))
  res.status(429).json({
    type: "not_allowed",
    code: "RATE_LIMITED",
    message: `Too many attempts for this account; retry in ${retryAfterSeconds}s`,
  })
}
