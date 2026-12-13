import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import {
  COMMISSION_RATE_LIMITS,
  IDEMPOTENCY_INFLIGHT_TTL_MS,
  PUBLIC_REVIEW_RATE,
  QUOTE_RATE_LIMITS,
  REVIEW_RATE_LIMITS,
  anonymousRateLimitRequests,
  checkOrigin,
  idempotencyAppliesTo,
  idempotencyFingerprint,
  isIdempotencyKey,
  quoteRateBucketFor,
  rateBucketFor,
  rateLimitKeysFor,
  reviewRateBucketFor,
} from "./policy"
import {
  claimIdempotency,
  completeIdempotency,
  extendIdempotency,
  releaseIdempotency,
  takeTokens,
} from "./store"

/**
 * The three request guards behind `authenticate("customer")` on the commission
 * Store API family.
 *
 * Order matters and is fixed in `src/api/middlewares.ts`: authenticate, then
 * origin, then rate limit, then idempotency. Authentication first means the
 * per-customer budget has an identity, and means an unauthenticated flood is
 * refused before it can spend another customer's quota.
 *
 * Bodies are rejected with the same `{ type, code, message }` shape the route
 * handlers use, so the storefront has one error contract for this family.
 */

const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"])

/**
 * Loopback origins are trusted outside production so a local storefront on
 * another port can call the API. That trust is keyed on `NODE_ENV`, which a
 * deployment can forget to set — so say once, loudly, that it is active in a
 * non-development environment.
 */
let loopbackTrustWarned = false

function warnLoopbackTrust() {
  if (loopbackTrustWarned) return
  loopbackTrustWarned = true
  console.warn(
    `[security] Loopback origins are trusted because NODE_ENV=${process.env.NODE_ENV ?? "unset"}. ` +
      "Set NODE_ENV=production on any public deployment.",
  )
}

/** `MedusaRequest` does not declare these; Express and the session middleware set them. */
type HardenedRequest = MedusaRequest & {
  auth_context?: { actor_id?: unknown; actor_type?: unknown }
  session?: { auth_context?: { actor_id?: unknown; actor_type?: unknown } }
  ip?: string
  originalUrl?: string
}

type CodedResponse = MedusaResponse & { json: (body: unknown) => MedusaResponse }

function sendRefusal(
  res: MedusaResponse,
  status: number,
  type: string,
  code: string,
  message: string,
): void {
  res.status(status).json({ type, code, message })
}

/** The authenticated customer, or null. `authenticate` runs before these guards. */
function customerActorId(req: HardenedRequest): string | null {
  const auth = req.auth_context
  if (!auth || auth.actor_type !== "customer") return null
  return typeof auth.actor_id === "string" && auth.actor_id.length > 0 ? auth.actor_id : null
}

/**
 * True when this request authenticated from the Medusa session cookie — the
 * only CSRF-capable shape. `authenticate` prefers the session over the bearer
 * header, so a matching actor in `req.session.auth_context` is the signal.
 */
function cookieAuthenticated(req: HardenedRequest): boolean {
  const actorId = customerActorId(req)
  const sessionActor = req.session?.auth_context?.actor_id
  return actorId !== null && sessionActor === actorId
}

/**
 * `app.set("trust proxy", 1)` is set by Medusa, so `req.ip` is the client hop.
 *
 * No length limit here on purpose: this value is attacker-controlled when the
 * instance is directly reachable, and dropping an over-long value would drop the
 * address bucket with it. `clientAddressKey` hashes whatever arrives, so any
 * shape still shares one budget under `ip:unknown` at worst.
 */
function clientAddress(req: HardenedRequest): string | null {
  const ip = req.ip
  if (typeof ip !== "string" || ip.length === 0) return null
  return ip
}

/** The exact origins from the validated `STORE_CORS` (`projectConfig.http.storeCors`). */
function storeOriginAllowlist(req: MedusaRequest): string[] {
  return configuredOrigins(req, "storeCors")
}

/**
 * The exact origins from the validated `ADMIN_CORS` (`projectConfig.http.adminCors`).
 *
 * The Admin SPA is either served by Medusa itself or hosted separately with
 * `ADMIN_BACKEND_URL`; in both cases the browser's `Origin` is the admin host,
 * which `ADMIN_CORS` already names. Reusing `STORE_CORS` here would trust the
 * storefront origin for admin mutations.
 */
function adminOriginAllowlist(req: MedusaRequest): string[] {
  return configuredOrigins(req, "adminCors")
}

function configuredOrigins(
  req: MedusaRequest,
  key: "storeCors" | "adminCors"
): string[] {
  try {
    const configModule = req.scope.resolve(ContainerRegistrationKeys.CONFIG_MODULE)
    const value: unknown = configModule?.projectConfig?.http?.[key]
    if (typeof value === "string") {
      return value
        .split(",")
        .map((origin) => origin.trim())
        .filter((origin) => origin.length > 0)
    }
    if (Array.isArray(value)) {
      return value.filter((entry): entry is string => typeof entry === "string")
    }
  } catch {
    // A missing config module is not a reason to skip the check: an empty
    // allowlist makes every browser origin foreign.
  }
  return []
}

/**
 * True when an Admin request authenticated from the Medusa session cookie.
 *
 * The same CSRF reasoning as the customer guard: a bearer token or an API key is
 * not an ambient credential a foreign page can make a browser attach, so only
 * the cookie shape requires an `Origin`.
 */
function userCookieAuthenticated(req: HardenedRequest): boolean {
  const auth = req.auth_context
  if (!auth || auth.actor_type !== "user") return false
  const sessionActor = req.session?.auth_context?.actor_id
  return typeof auth.actor_id === "string" && sessionActor === auth.actor_id
}

/**
 * The shared body of both origin guards.
 *
 * A server-to-server caller (no `Origin`, no session cookie) passes: it holds no
 * ambient credential. A browser request must carry an allowlisted `Origin`; the
 * opaque `null` origin, a foreign origin, and a cookie-authenticated request
 * with no origin at all are all refused.
 */
async function runOriginGuard(
  req: HardenedRequest,
  res: MedusaResponse,
  next: MedusaNextFunction,
  options: {
    allowlist: readonly string[]
    cookieAuthenticated: boolean
    allowLoopback: boolean
  }
): Promise<void> {
  if (!UNSAFE_METHODS.has(req.method.toUpperCase())) {
    next()
    return
  }

  const verdict = checkOrigin({
    origin: typeof req.headers.origin === "string" ? req.headers.origin : null,
    allowlist: options.allowlist,
    cookieAuthenticated: options.cookieAuthenticated,
    allowLoopback: options.allowLoopback,
  })

  if (verdict === "allow") {
    next()
    return
  }

  if (verdict === "missing") {
    sendRefusal(
      res,
      403,
      "forbidden",
      "ORIGIN_REQUIRED",
      "A browser mutation must carry an Origin header",
    )
    return
  }

  sendRefusal(res, 403, "forbidden", "ORIGIN_NOT_ALLOWED", "Origin is not allowed")
}

function loopbackTrust(): boolean {
  const allowLoopback = process.env.NODE_ENV !== "production"
  if (allowLoopback && process.env.NODE_ENV !== "development") warnLoopbackTrust()
  return allowLoopback
}

/**
 * Exact-origin check for unsafe requests.
 *
 * A server-to-server caller (no `Origin`, no session cookie) passes: it holds no
 * ambient credential. A browser request must carry an allowlisted `Origin`;
 * the opaque `null` origin, a foreign origin, and a cookie-authenticated request
 * with no origin at all are all refused.
 */
export async function commissionOriginGuard(
  req: HardenedRequest,
  res: MedusaResponse,
  next: MedusaNextFunction,
): Promise<void> {
  await runOriginGuard(req, res, next, {
    allowlist: storeOriginAllowlist(req),
    cookieAuthenticated: cookieAuthenticated(req),
    allowLoopback: loopbackTrust(),
  })
}

/**
 * Exact-origin check for the Admin commission family (§8.7.3 G8/G12).
 *
 * A staff browser session is a cookie session like any other, so the same rule
 * applies with the admin host instead of the storefront host. An API-key or
 * bearer caller carries no ambient credential and passes.
 */
export async function adminOriginGuard(
  req: HardenedRequest,
  res: MedusaResponse,
  next: MedusaNextFunction,
): Promise<void> {
  await runOriginGuard(req, res, next, {
    allowlist: adminOriginAllowlist(req),
    cookieAuthenticated: userCookieAuthenticated(req),
    allowLoopback: loopbackTrust(),
  })
}

type RateLimitRule = {
  perCustomer: number
  perIp: number
  burst: number
  windowMs: number
}

/**
 * The shared body of a per-customer/per-address guard.
 *
 * Both budgets are charged for one request. Over-limit answers 429 with
 * `Retry-After` (seconds) and the stable `RATE_LIMITED` code; the address budget
 * is what stops a script that registers a fresh customer per attempt.
 */
async function runRateLimitGuard(
  req: HardenedRequest,
  res: MedusaResponse,
  next: MedusaNextFunction,
  options: {
    bucketFor: (method: string, path: string) => string | null
    limits: Readonly<Record<string, RateLimitRule>>
    action: string
  },
): Promise<void> {
  const bucket = options.bucketFor(req.method, req.originalUrl ?? req.path)
  if (bucket === null) {
    next()
    return
  }

  const customerId = customerActorId(req)
  if (customerId === null) {
    // Unauthenticated: `authenticate` has already answered 401. Do not spend
    // any budget on behalf of an unknown actor.
    next()
    return
  }

  const rule = options.limits[bucket]
  if (!rule) {
    next()
    return
  }

  const requests = rateLimitKeysFor(bucket, rule, customerId, clientAddress(req)).map(
    (entry) => ({
      key: entry.key,
      allowance: entry.allowance,
      windowMs: rule.windowMs,
      capacity: rule.burst,
    }),
  )

  const result = await takeTokens(requests)
  if (result.allowed) {
    next()
    return
  }

  const retryAfterSeconds = Math.max(1, Math.ceil(result.retryAfterMs / 1000))
  res.setHeader("Retry-After", String(retryAfterSeconds))
  sendRefusal(
    res,
    429,
    "rate_limited",
    "RATE_LIMITED",
    `Too many requests for this ${options.action}; retry in ${retryAfterSeconds}s`,
  )
}

/**
 * The commission family's budgets (§8.7.3 I).
 */
export async function commissionRateLimitGuard(
  req: HardenedRequest,
  res: MedusaResponse,
  next: MedusaNextFunction,
): Promise<void> {
  await runRateLimitGuard(req, res, next, {
    bucketFor: rateBucketFor,
    limits: COMMISSION_RATE_LIMITS,
    action: "commission action",
  })
}

/**
 * The quote family's budgets (§8.7.3 I): create 5/h, accept 10/h, checkout 10/h,
 * plus upload-intent and finalize at 30/h. Same store, same key shape, bucket
 * names prefixed `quotes:` so the two families never share a counter.
 */
export async function quoteRateLimitGuard(
  req: HardenedRequest,
  res: MedusaResponse,
  next: MedusaNextFunction,
): Promise<void> {
  await runRateLimitGuard(req, res, next, {
    bucketFor: quoteRateBucketFor,
    limits: QUOTE_RATE_LIMITS,
    action: "quote action",
  })
}

/**
 * The review family's budget (§9.8 item 6): five submissions per hour per
 * customer, burst two. Reads are unmetered here and carry the anonymous budget
 * below instead, because a published review is public content.
 */
export async function reviewRateLimitGuard(
  req: HardenedRequest,
  res: MedusaResponse,
  next: MedusaNextFunction,
): Promise<void> {
  await runRateLimitGuard(req, res, next, {
    bucketFor: reviewRateBucketFor,
    limits: REVIEW_RATE_LIMITS,
    action: "review action",
  })
}

/**
 * The anonymous counterpart for public review reads.
 *
 * A product page and the `/reviews` index are visitor-facing and load without an
 * account, so the only key is the address. Nothing here mints a credential (the
 * photos that would need one are not built), so the budget is a flood break, not
 * a security control.
 */
export async function publicReviewRateLimitGuard(
  req: HardenedRequest,
  res: MedusaResponse,
  next: MedusaNextFunction,
): Promise<void> {
  const result = await takeTokens(
    anonymousRateLimitRequests("reviews", clientAddress(req), PUBLIC_REVIEW_RATE),
  )
  if (result.allowed) {
    next()
    return
  }

  const retryAfterSeconds = Math.max(1, Math.ceil(result.retryAfterMs / 1000))
  res.setHeader("Retry-After", String(retryAfterSeconds))
  sendRefusal(
    res,
    429,
    "rate_limited",
    "RATE_LIMITED",
    `Too many requests; retry in ${retryAfterSeconds}s`,
  )
}

/**
 * The anonymous counterpart: one per-address budget on the public gallery.
 *
 * There is no customer to key on and no authentication to wait for, so this
 * guard runs before anything else on `/store/custom/gallery*`. It exists
 * because the thumbnail route mints a signed URL per request: a public route
 * that hands out credentials should cost an attacker something.
 */
export async function publicGalleryRateLimitGuard(
  req: HardenedRequest,
  res: MedusaResponse,
  next: MedusaNextFunction,
): Promise<void> {
  const result = await takeTokens(anonymousRateLimitRequests("gallery", clientAddress(req)))
  if (result.allowed) {
    next()
    return
  }

  const retryAfterSeconds = Math.max(1, Math.ceil(result.retryAfterMs / 1000))
  res.setHeader("Retry-After", String(retryAfterSeconds))
  sendRefusal(
    res,
    429,
    "rate_limited",
    "RATE_LIMITED",
    `Too many requests; retry in ${retryAfterSeconds}s`,
  )
}

/**
 * Idempotency for create/upload/checkout (§8.7.3 I and §9.6).
 *
 * The header is optional so existing clients keep working, but when it is
 * present it is honoured for the whole family:
 *  - first sight claims the key and runs the handler;
 *  - a concurrent duplicate is `IDEMPOTENCY_REQUEST_IN_PROGRESS` (409);
 *  - a completed duplicate replays the stored status and body, marked with
 *    `Idempotent-Replayed: true`;
 *  - the same key with a different body is `IDEMPOTENCY_KEY_REUSED` (409), so a
 *    key cannot be used to replay one create onto another;
 *  - a non-2xx outcome releases the key, so a corrected retry is not answered
 *    from a stored refusal.
 */
async function runIdempotencyGuard(
  req: HardenedRequest,
  res: MedusaResponse,
  next: MedusaNextFunction,
): Promise<void> {
  const raw = req.get("idempotency-key")
  if (raw === undefined || raw === null || raw === "") {
    next()
    return
  }

  // Reads and the checkout routes are deliberately outside the replay surface
  // (see `idempotencyAppliesTo`): a GET answered from a stored snapshot is
  // stale, and a stored checkout body would keep a payment `client_secret`.
  if (!idempotencyAppliesTo(req.method, req.originalUrl ?? req.path)) {
    next()
    return
  }

  const customerId = customerActorId(req)
  if (customerId === null) {
    next()
    return
  }

  if (!isIdempotencyKey(raw)) {
    sendRefusal(
      res,
      400,
      "invalid_data",
      "IDEMPOTENCY_KEY_INVALID",
      "Idempotency-Key must be 16-64 characters of [A-Za-z0-9_-]",
    )
    return
  }

  const fingerprint = idempotencyFingerprint(
    req.method,
    req.originalUrl ?? req.path,
    req.body,
  )

  const outcome = await claimIdempotency({ customerId, key: raw, fingerprint })

  switch (outcome.outcome) {
    case "replay": {
      res.setHeader("Idempotent-Replayed", "true")
      res.status(outcome.status).json(outcome.body)
      return
    }
    case "reused": {
      sendRefusal(
        res,
        409,
        "conflict",
        "IDEMPOTENCY_KEY_REUSED",
        "This Idempotency-Key was already used for a different request",
      )
      return
    }
    case "unavailable": {
      // Fail closed: without the shared claim store a retry cannot be
      // distinguished from a new request, and re-running a create is worse than
      // asking the client to retry.
      res.setHeader("Retry-After", "5")
      sendRefusal(
        res,
        503,
        "service_unavailable",
        "IDEMPOTENCY_UNAVAILABLE",
        "Idempotent request handling is temporarily unavailable; retry shortly",
      )
      return
    }
    case "inflight": {
      res.setHeader("Retry-After", String(Math.ceil(IDEMPOTENCY_INFLIGHT_TTL_MS / 60000) * 60))
      sendRefusal(
        res,
        409,
        "conflict",
        "IDEMPOTENCY_REQUEST_IN_PROGRESS",
        "An identical request is still being processed",
      )
      return
    }
    case "fresh": {
      const { nonce } = outcome
      const response = res as CodedResponse
      const send = response.json.bind(res)
      let settled = false

      /**
       * A 2xx is not sent until its replay record is durable. Sending first and
       * writing afterwards left the pending claim on a 60-second TTL, so a
       * completion write that failed turned the 24-hour replay guarantee into a
       * 60-second one — and a retry just after it re-ran the create. The wait is
       * bounded by `runWrite`'s retries (~75 ms).
       *
       * Every write is conditional on this claim's nonce, so a handler that
       * outlives the pending TTL cannot overwrite or delete a record a later
       * request legitimately completed.
       */
      response.json = (body: unknown) => {
        const status = res.statusCode

        if (status < 200 || status >= 300) {
          settled = true
          void releaseIdempotency({ customerId, key: raw, nonce }).catch(() => undefined)
          return send(body) as MedusaResponse
        }

        void completeIdempotency({
          customerId,
          key: raw,
          fingerprint,
          nonce,
          status,
          body,
        })
          .then((written) => {
            // Could not record the result: keep the claim alive for the full
            // TTL so a retry is refused as in-flight rather than re-executing.
            if (!written) return extendIdempotency({ customerId, key: raw, nonce })
            return true
          })
          .catch(() => undefined)
          .finally(() => {
            settled = true
            send(body)
          })

        return res as MedusaResponse
      }

      /**
       * A response that never reaches `res.json` — Express's own 404/405/415 for
       * an unknown child or a wrong verb — would otherwise leave the claim held
       * for its 60 s TTL, so the corrected retry answers 409. Release it.
       */
      res.once("finish", () => {
        if (settled) return
        settled = true
        void releaseIdempotency({ customerId, key: raw, nonce }).catch(() => undefined)
      })

      next()
      return
    }
    default: {
      // Exhaustive by construction; a future outcome must not fall through and
      // leave the request with neither a response nor `next()`.
      sendRefusal(res, 500, "internal_error", "IDEMPOTENCY_UNAVAILABLE", "An unexpected error occurred")
    }
  }
}

export async function commissionIdempotencyGuard(
  req: HardenedRequest,
  res: MedusaResponse,
  next: MedusaNextFunction,
): Promise<void> {
  await runIdempotencyGuard(req, res, next)
}

/**
 * The same replay surface for the quote family. The path exclusions live in
 * `idempotencyAppliesTo`, so this wrapper exists to keep each family's wiring
 * explicit in `src/api/middlewares.ts` rather than to change behaviour.
 */
export async function quoteIdempotencyGuard(
  req: HardenedRequest,
  res: MedusaResponse,
  next: MedusaNextFunction,
): Promise<void> {
  await runIdempotencyGuard(req, res, next)
}
