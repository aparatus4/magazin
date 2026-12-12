import { createHash } from "node:crypto"

/**
 * The pure half of the commission Store API hardening (§8.7.3 I and the
 * "Protect routes" item in §9.6).
 *
 * Nothing here reads `process.env`, touches Redis, or imports Medusa: the
 * origin allowlist, the path→budget table, the token-bucket arithmetic, the
 * idempotency-key format and the request fingerprint are decisions, and they
 * are exercised directly by `verify-route-hardening` without a running server.
 *
 * The store (`./store.ts`) executes them; `src/api/middlewares.ts` wires them.
 */

// ---------------------------------------------------------------------------
// Rate limits — §8.7.3 I, restricted to the routes that exist
// ---------------------------------------------------------------------------

export interface TokenBucketRule {
  /** Allowed requests per customer per window. */
  readonly perCustomer: number
  /** Allowed requests per network address per window. */
  readonly perIp: number
  /**
   * Bucket capacity: how many requests may arrive back to back before the
   * sustained rate applies. A burst smaller than the window allowance is what
   * makes the limit a token bucket rather than a fixed window.
   */
  readonly burst: number
  readonly windowMs: number
}

const HOUR_MS = 60 * 60 * 1000

/**
 * The §8.7.3 I table for the commission family.
 *
 * `commission:proof` is not a row in that table — the table lists only create,
 * upload-intents, finalize, checkout and the quote endpoints — but leaving the
 * two proof actions unmetered would be the one hole in the family, so they
 * carry the checkout budget until the table gains an explicit row (recorded in
 * PLAN §9.6 and §11).
 */
export const COMMISSION_RATE_LIMITS = {
  "commission:create": { perCustomer: 5, perIp: 20, burst: 3, windowMs: HOUR_MS },
  "commission:upload-intent": { perCustomer: 30, perIp: 60, burst: 5, windowMs: HOUR_MS },
  "commission:finalize": { perCustomer: 30, perIp: 60, burst: 5, windowMs: HOUR_MS },
  "commission:checkout": { perCustomer: 10, perIp: 30, burst: 2, windowMs: HOUR_MS },
  "commission:proof": { perCustomer: 10, perIp: 30, burst: 2, windowMs: HOUR_MS },
  // Deleting a photograph is rare and irreversible; a tight budget is free.
  "commission:delete": { perCustomer: 20, perIp: 40, burst: 4, windowMs: HOUR_MS },
} as const satisfies Record<string, TokenBucketRule>

export type CommissionRateBucket = keyof typeof COMMISSION_RATE_LIMITS

const COMMISSION_ROOT = "/store/custom/commissions"

const BUCKET_PATTERNS: ReadonlyArray<{
  pattern: RegExp
  bucket: CommissionRateBucket
}> = [
  { pattern: /^\/store\/custom\/commissions$/, bucket: "commission:create" },
  {
    pattern: /^\/store\/custom\/commissions\/[^/]+\/assets\/upload-intents$/,
    bucket: "commission:upload-intent",
  },
  {
    pattern: /^\/store\/custom\/commissions\/[^/]+\/assets\/[^/]+\/finalize$/,
    bucket: "commission:finalize",
  },
  {
    pattern: /^\/store\/custom\/commissions\/[^/]+\/checkout\/(?:deposit|balance)$/,
    bucket: "commission:checkout",
  },
  {
    pattern: /^\/store\/custom\/commissions\/[^/]+\/proof\/(?:approval|changes)$/,
    bucket: "commission:proof",
  },
  {
    // Withdrawing promotional consent is a deletion-shaped mutation; it shares
    // the delete budget rather than inventing a second table entry.
    pattern:
      /^\/store\/custom\/commissions\/[^/]+\/assets\/[^/]+\/marketing-consent$/,
    bucket: "commission:delete",
  },
  {
    // The asset resource itself: only DELETE exists there (the customer's
    // delete-on-request), so the budget covers the whole path.
    pattern: /^\/store\/custom\/commissions\/[^/]+\/assets\/[^/]+$/,
    bucket: "commission:delete",
  },
]

/**
 * The budget a request belongs to, or `null` when the route is not a metered
 * mutation. Only unsafe methods are metered: a GET is bounded by its own
 * read limits, and metering it here would double-count retries.
 *
 * An unknown child of the family returns `null` rather than falling back to the
 * create budget: a route that does not exist answers 404, and inventing a
 * budget for it would silently paper over a new route shipping unmetered.
 */
export function rateBucketFor(
  method: string,
  path: string,
): CommissionRateBucket | null {
  const verb = method.toUpperCase()
  if (verb === "GET" || verb === "HEAD" || verb === "OPTIONS") return null

  const clean = normalisePath(path)
  if (clean !== COMMISSION_ROOT && !clean.startsWith(`${COMMISSION_ROOT}/`)) {
    return null
  }

  for (const { pattern, bucket } of BUCKET_PATTERNS) {
    if (pattern.test(clean)) return bucket
  }

  return null
}

/**
 * Lower-cased and stripped of a query string and trailing slashes.
 *
 * Express routes are case-insensitive by default (`path-to-regexp` compiles them
 * with the `i` flag), so `/STORE/CUSTOM/COMMISSIONS` reaches the same handler as
 * the lower-case path. Every matcher and bucket decision here has to agree with
 * that, or the guards silently skip a case variant the route still serves.
 */
export function normalisePath(path: string): string {
  const withoutQuery = path.split("?")[0] ?? ""
  const trimmed = withoutQuery.replace(/\/+$/, "").toLowerCase()
  return trimmed.length === 0 ? "/" : trimmed
}

/* --------------------------------------------------------------------------- *
 * The quote family (§8.7.3 I, §9.7 items 2562/2593)
 *
 * The same budgets the plan's table already names for quotes: create 5/h,
 * accept 10/h, checkout 10/h, plus the two upload hops the table lists once for
 * commissions and that quotes share by shape. The bucket names are prefixed
 * `quotes:` so they can never collide with a commission key in the shared store.
 * ------------------------------------------------------------------------- */

export const QUOTE_RATE_LIMITS = {
  "quotes:create": { perCustomer: 5, perIp: 20, burst: 3, windowMs: HOUR_MS },
  "quotes:upload-intent": { perCustomer: 30, perIp: 60, burst: 5, windowMs: HOUR_MS },
  "quotes:finalize": { perCustomer: 30, perIp: 60, burst: 5, windowMs: HOUR_MS },
  "quotes:accept": { perCustomer: 10, perIp: 30, burst: 3, windowMs: HOUR_MS },
  "quotes:checkout": { perCustomer: 10, perIp: 30, burst: 2, windowMs: HOUR_MS },
  "quotes:complete": { perCustomer: 10, perIp: 30, burst: 2, windowMs: HOUR_MS },
} as const satisfies Record<string, TokenBucketRule>

export type QuoteRateBucket = keyof typeof QUOTE_RATE_LIMITS

const QUOTE_ROOT = "/store/custom/quotes"

const QUOTE_BUCKET_PATTERNS: ReadonlyArray<{
  pattern: RegExp
  bucket: QuoteRateBucket
}> = [
  { pattern: /^\/store\/custom\/quotes$/, bucket: "quotes:create" },
  {
    pattern: /^\/store\/custom\/quotes\/[^/]+\/assets\/upload-intents$/,
    bucket: "quotes:upload-intent",
  },
  {
    pattern: /^\/store\/custom\/quotes\/[^/]+\/assets\/[^/]+\/finalize$/,
    bucket: "quotes:finalize",
  },
  { pattern: /^\/store\/custom\/quotes\/[^/]+\/accept$/, bucket: "quotes:accept" },
  { pattern: /^\/store\/custom\/quotes\/[^/]+\/checkout$/, bucket: "quotes:checkout" },
  { pattern: /^\/store\/custom\/quotes\/[^/]+\/complete$/, bucket: "quotes:complete" },
]

/**
 * The budget a quote request belongs to, or `null`. Reads (`GET …/:id`,
 * `GET …/:id/analysis`) are unmetered by this table; an unknown child is `null`
 * rather than borrowing the create budget, exactly as in the commission family.
 */
export function quoteRateBucketFor(
  method: string,
  path: string,
): QuoteRateBucket | null {
  const verb = method.toUpperCase()
  if (verb === "GET" || verb === "HEAD" || verb === "OPTIONS") return null

  const clean = normalisePath(path)
  if (clean !== QUOTE_ROOT && !clean.startsWith(`${QUOTE_ROOT}/`)) return null

  for (const { pattern, bucket } of QUOTE_BUCKET_PATTERNS) {
    if (pattern.test(clean)) return bucket
  }

  return null
}

// ---------------------------------------------------------------------------
// Token bucket
// ---------------------------------------------------------------------------

export interface TokenState {
  tokens: number
  updatedAt: number
}

export interface TokenDecision {
  allowed: boolean
  state: TokenState
  /** Milliseconds until one token is available when refused. */
  retryAfterMs: number
}

/**
 * Classic token bucket, for one key.
 *
 * `capacity` is the burst; tokens refill continuously at
 * `allowance / windowMs`, so a client that stays under the hourly rate never
 * notices the limit while a script is stopped after `burst` requests.
 *
 * `Math.max(0, now - updatedAt)` matters: a clock that steps backwards must
 * not mint tokens, and a stored state newer than `now` must not throw away the
 * request.
 */
export function consumeToken(
  state: TokenState | undefined,
  now: number,
  allowance: number,
  windowMs: number,
  capacity: number,
): TokenDecision {
  const refillPerMs = allowance / windowMs

  let tokens: number
  if (!state || !Number.isFinite(state.tokens) || !Number.isFinite(state.updatedAt)) {
    tokens = capacity
  } else {
    const elapsed = Math.max(0, now - state.updatedAt)
    tokens = Math.min(capacity, state.tokens + elapsed * refillPerMs)
  }

  if (tokens >= 1) {
    return {
      allowed: true,
      state: { tokens: tokens - 1, updatedAt: now },
      retryAfterMs: 0,
    }
  }

  const missing = 1 - tokens
  return {
    allowed: false,
    // A refusal does not consume; the state still refills for the next caller.
    state: { tokens, updatedAt: now },
    retryAfterMs: Math.max(1, Math.ceil(missing / refillPerMs)),
  }
}

/** The two budgets one request is counted against: the actor and the address. */
/**
 * The per-address bucket key never contains the address itself.
 *
 * Two reasons, both practical: an address is personal data that §8.7.3 J keeps
 * out of logs and keys, and an unrecognised or over-long value must still share
 * one budget rather than being dropped. Dropping it was a real defect — the
 * address key is the only control against a script that registers a fresh
 * customer per attempt, and it silently disappeared for any value over 64
 * characters, which is exactly the value an attacker controls.
 */
export function clientAddressKey(value: string | null | undefined): string {
  const raw = typeof value === "string" ? value.trim() : ""
  if (raw.length === 0) return "unknown"
  return createHash("sha256").update(raw).digest("hex").slice(0, 32)
}

/**
 * The review family (§9.8 item 6).
 *
 * One write exists — submitting a review — and it is rare per customer, so the
 * budget is small and per identity: a customer writing three reviews in an hour
 * has genuinely bought three things, and a burst of two covers a two-order
 * delivery arriving at once. Reads are anonymous and get the address budget
 * below instead.
 */
export const REVIEW_RATE_LIMITS = {
  "reviews:submit": { perCustomer: 5, perIp: 15, burst: 2, windowMs: HOUR_MS },
  /**
   * Photos: three per review, a handful of reviews a year, but a customer may
   * delete and re-pick a bad shot. The budget covers a retry loop without
   * opening a write amplifier — each accepted photo is a decode and an upload.
   */
  "reviews:photo": { perCustomer: 12, perIp: 30, burst: 3, windowMs: HOUR_MS },
} as const satisfies Record<string, TokenBucketRule>

export type ReviewRateBucket = keyof typeof REVIEW_RATE_LIMITS

const REVIEW_ROOT = "/store/custom/reviews"

const REVIEW_BUCKET_PATTERNS: ReadonlyArray<{
  pattern: RegExp
  bucket: ReviewRateBucket
}> = [
  { pattern: /^\/store\/custom\/reviews$/, bucket: "reviews:submit" },
  // POST /reviews/:id/photos and DELETE /reviews/:id/photos/:photo_id
  {
    pattern: /^\/store\/custom\/reviews\/[^/]+\/photos(?:\/[^/]+)?$/,
    bucket: "reviews:photo",
  },
]

export function reviewRateBucketFor(
  method: string,
  path: string,
): ReviewRateBucket | null {
  const verb = method.toUpperCase()
  if (verb === "GET" || verb === "HEAD" || verb === "OPTIONS") return null

  const clean = normalisePath(path)
  if (clean !== REVIEW_ROOT && !clean.startsWith(`${REVIEW_ROOT}/`)) return null

  for (const { pattern, bucket } of REVIEW_BUCKET_PATTERNS) {
    if (pattern.test(clean)) return bucket
  }

  return null
}

/**
 * Published reviews are a public read: a product page and the `/reviews` index
 * load without an account, so the only key available is the address. The budget
 * is generous for a visit that paginates once and mean for a script.
 */
export const PUBLIC_REVIEW_RATE = {
  windowMs: 60_000,
  perIp: 90,
  burst: 30,
} as const

/**
 * The public gallery is the one anonymous corner of this family: a visitor with
 * no account can list consented works and follow a signed thumbnail. It is a
 * cheap read and a cached page, but it is still a credential-minting endpoint,
 * so it carries its own per-address budget rather than none (D-39, §8.7.3 I).
 * It is deliberately generous — a normal visit loads one list and a handful of
 * tiles — and there is no per-customer key, because there is no customer.
 */
export const PUBLIC_GALLERY_RATE = {
  windowMs: 60_000,
  perIp: 60,
  burst: 20,
} as const

/** Every anonymous budget key for one public scope, keyed by hashed address. */
export function anonymousRateLimitRequests(
  scope: string,
  address: string | null,
  rate: { perIp: number; windowMs: number; burst: number } = PUBLIC_GALLERY_RATE
): Array<{ key: string; allowance: number; windowMs: number; capacity: number }> {
  return [
    {
      key: `forma:rl:${scope}:ip:${clientAddressKey(address)}`,
      allowance: rate.perIp,
      windowMs: rate.windowMs,
      capacity: rate.burst,
    },
  ]
}

export function rateLimitKeys(
  bucket: CommissionRateBucket,
  customerId: string,
  address: string | null,
): Array<{ key: string; allowance: number; label: "customer" | "ip" }> {
  return rateLimitKeysFor(bucket, COMMISSION_RATE_LIMITS[bucket], customerId, address)
}

/**
 * The key pair for one budget under any scope name. The scope is the bucket
 * name, so two families that share a store cannot share a counter by accident.
 */
export function rateLimitKeysFor(
  scope: string,
  rule: { perCustomer: number; perIp: number },
  customerId: string,
  address: string | null,
): Array<{ key: string; allowance: number; label: "customer" | "ip" }> {
  const keys: Array<{ key: string; allowance: number; label: "customer" | "ip" }> = [
    {
      key: `forma:rl:${scope}:customer:${customerId}`,
      allowance: rule.perCustomer,
      label: "customer",
    },
  ]

  // Always present: an unknown address still shares one budget with every other
  // unknown address instead of escaping the address limit entirely.
  keys.push({
    key: `forma:rl:${scope}:ip:${clientAddressKey(address)}`,
    allowance: rule.perIp,
    label: "ip",
  })

  return keys
}

// ---------------------------------------------------------------------------
// Origin / CSRF
// ---------------------------------------------------------------------------

export type OriginVerdict = "allow" | "foreign" | "missing"

export interface OriginFacts {
  /** `Origin` header verbatim, `null` when absent. */
  origin: string | null
  /** Exact origins from `STORE_CORS`, already validated as exact http(s) origins. */
  allowlist: readonly string[]
  /**
   * True when this request authenticated from the Medusa session cookie. That
   * is the only CSRF-capable shape: a bearer token is not an ambient credential
   * a foreign page can make the browser attach.
   */
  cookieAuthenticated: boolean
  /** Loopback origins are trusted only outside production. */
  allowLoopback: boolean
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"])

const parseOrigin = (value: string): string | null => {
  try {
    const url = new URL(value)
    if (url.protocol !== "http:" && url.protocol !== "https:") return null
    return url.origin
  } catch {
    return null
  }
}

const isLoopback = (origin: string): boolean => {
  const url = new URL(origin)
  return LOOPBACK_HOSTS.has(url.hostname) || url.hostname.endsWith(".localhost")
}

/**
 * Exact-origin decision for an unsafe request.
 *
 * Three cases, and only three:
 *  - No `Origin` at all and the caller is not cookie-authenticated: a
 *    server-to-server call (the storefront BFF, a CLI). No ambient credentials
 *    exist to be abused, so there is nothing to check.
 *  - No `Origin` but a session cookie authenticated it: a browser would have
 *    sent `Origin` on POST, so this is either a stripped header or a
 *    non-browser replaying a cookie. Fail closed.
 *  - `Origin` present: it must equal one of the configured origins exactly. No
 *    host fallback, no suffix match, no wildcard, and the opaque `null` origin
 *    is always refused.
 */
export function checkOrigin(facts: OriginFacts): OriginVerdict {
  if (facts.origin === null || facts.origin === "") {
    return facts.cookieAuthenticated ? "missing" : "allow"
  }

  if (facts.origin === "null") return "foreign"

  const origin = parseOrigin(facts.origin)
  if (origin === null) return "foreign"

  for (const allowed of facts.allowlist) {
    const permitted = parseOrigin(allowed)
    if (permitted !== null && permitted === origin) return "allow"
  }

  if (facts.allowLoopback && isLoopback(origin)) return "allow"

  return "foreign"
}

// ---------------------------------------------------------------------------
// Idempotency keys
// ---------------------------------------------------------------------------

/**
 * Which mutation may be replayed from a stored body.
 *
 * The rule is: only a response that carries no credential is worth caching.
 *
 * - Reads are excluded — a `GET` carrying the header would otherwise be answered
 *   from a 24-hour-old commission snapshot instead of current state.
 * - The two checkout routes are excluded: their body carries the Payment
 *   Session's `client_secret`, and §8.7.3 J forbids keeping a payment credential
 *   even in a log. They do not need the replay — the charge workflow is already
 *   idempotent per charge identity and returns the same charge, cart and secret
 *   on a repeat call.
 * - `upload-intents` is excluded for the same reason in a different currency: its
 *   response *is* a 15-minute presigned PUT URL, so a replay after that window
 *   would answer 2xx with a dead credential. A double-submit costs one extra
 *   intent row, bounded by the rate limit and removed by the expiry sweep.
 */
const REPLAY_EXCLUDED_PATTERNS: readonly RegExp[] = [
  /^\/store\/custom\/commissions\/[^/]+\/checkout\/(?:deposit|balance)$/,
  /^\/store\/custom\/commissions\/[^/]+\/assets\/upload-intents$/,
  /*
   * The quote family has the same two exclusions for the same reasons, and one
   * more that is forward-looking: the quote checkout route will carry the
   * Payment Session's `client_secret` once item 2576 lands, so its response is
   * never stored. Upload intents answer a 15-minute presigned PUT plus its
   * intent token, which would be dead on replay.
   */
  /^\/store\/custom\/quotes\/[^/]+\/checkout$/,
  /^\/store\/custom\/quotes\/[^/]+\/assets\/upload-intents$/,
]

export function idempotencyAppliesTo(method: string, path: string): boolean {
  const verb = method.toUpperCase()
  if (verb !== "POST" && verb !== "PUT" && verb !== "PATCH" && verb !== "DELETE") return false
  const normalised = normalisePath(path)
  return !REPLAY_EXCLUDED_PATTERNS.some((pattern) => pattern.test(normalised))
}

/** Same shape the storefront issues: opaque, URL-safe, 16–64 characters. */
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{16,64}$/

export const isIdempotencyKey = (value: unknown): value is string =>
  typeof value === "string" && IDEMPOTENCY_KEY_PATTERN.test(value)

export const IDEMPOTENCY_INFLIGHT_TTL_MS = 60_000
export const IDEMPOTENCY_RESULT_TTL_MS = 24 * 60 * 60 * 1000

/** Stable JSON: sorted keys, so a semantically equal body hashes equally. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null"
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`

  const record = value as Record<string, unknown>
  const entries = Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
  return `{${entries.join(",")}}`
}

/**
 * What the key is *for*. A replayed key with a different body must be refused,
 * not answered from the stored response: otherwise one key would let a client
 * replay the first commission it ever created onto every later submission.
 */
export function idempotencyFingerprint(
  method: string,
  path: string,
  body: unknown,
): string {
  const material = `${method.toUpperCase()}\n${fingerprintPath(path)}\n${stableStringify(body ?? null)}`
  return createHash("sha256").update(material).digest("hex")
}

/**
 * The fingerprint's view of the path: query and trailing slashes are noise, but
 * case is not. Medusa ids are ULIDs (upper-case Crockford base32), so folding
 * case here would make `.../com_01J...` and `.../com_01j...` share one
 * fingerprint — a replay could then answer for a different resource — and would
 * change every stored fingerprint at deploy time.
 */
export function fingerprintPath(path: string): string {
  const withoutQuery = path.split("?")[0] ?? ""
  const trimmed = withoutQuery.replace(/\/+$/, "")
  return trimmed.length === 0 ? "/" : trimmed
}

/**
 * The storage key never contains the client's key verbatim: it is hashed with
 * the actor so two customers cannot collide, and the raw value never lands in a
 * log line or a Redis key dump.
 */
export function idempotencyStorageKey(customerId: string, key: string): string {
  const digest = createHash("sha256").update(key).digest("hex").slice(0, 32)
  return `forma:idem:${customerId}:${digest}`
}

// ---------------------------------------------------------------------------
// Request size caps
// ---------------------------------------------------------------------------

/**
 * Per-route JSON body ceilings, enforced by the framework's own body parser
 * (`bodyParser.sizeLimit`), so an oversized body is refused while streaming
 * rather than after it has been buffered. These are request bodies, not uploads:
 * a photo never passes through Medusa, it goes browser → presigned R2 PUT.
 */
export const COMMISSION_BODY_LIMITS = {
  create: "16kb",
  "upload-intent": "8kb",
  finalize: "8kb",
  checkout: "4kb",
  proof: "8kb",
} as const

export type CommissionBodyLimit = keyof typeof COMMISSION_BODY_LIMITS

/**
 * Per-route JSON body ceilings for the quote family, on the same rule: these are
 * request bodies, never uploads. Create carries the option triple and notes, so
 * it gets the same 16 KB as a commission brief; an acceptance names three
 * numbers and a digest, but 8 KB leaves room for a future revision field without
 * loosening the parser.
 */
export const QUOTE_BODY_LIMITS = {
  create: "16kb",
  "upload-intent": "8kb",
  finalize: "8kb",
  accept: "8kb",
  checkout: "4kb",
  complete: "2kb",
} as const

export type QuoteBodyLimit = keyof typeof QUOTE_BODY_LIMITS

/**
 * Per-route JSON body ceilings for reviews (§9.8 item 6).
 *
 * A submission is a rating, a title and at most 2,000 characters of prose, so
 * 8 KB is already generous; moderation is a verb and a short reason. Photos are
 * not part of this path — a review photo would need its own upload intent and a
 * public (not private) object policy, which is deliberately not built yet.
 */
export const REVIEW_BODY_LIMITS = {
  submit: "8kb",
  moderate: "8kb",
} as const

export type ReviewBodyLimit = keyof typeof REVIEW_BODY_LIMITS
