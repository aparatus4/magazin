/**
 * Pure request-hardening rules shared by the Server Actions, the server-only
 * guard and `node --test`.
 *
 * No `server-only`, no `next/headers`, no `process.env`: exactly like
 * `lib/cart/policy.ts` and `lib/checkout/policy.ts`, the decisions live here so
 * the security rules can be exercised without a request or a backend.
 *
 * Three controls belong to this module:
 *
 * 1. An explicit same-origin check. Next.js already rejects a Server Action
 *    whose `Origin` disagrees with `Host`, but it lets a request *without* an
 *    Origin header through (that case exists for non-browser clients). PLAN
 *    §8.7 / F-13 wants the storefront BFF to require a browser origin it can
 *    verify, so a missing or foreign origin is rejected here rather than
 *    tolerated.
 * 2. A sliding-window rate limit per identity. Cheap, in-process and
 *    per-instance: it blunts a scripted form flood, it is not a distributed
 *    quota. A multi-instance deployment needs a shared store.
 * 3. Idempotency keys for repeatable-looking create actions, so a double
 *    submit or a replayed action response cannot add a second line item.
 */

// ---------------------------------------------------------------------------
// Origin policy
// ---------------------------------------------------------------------------

export type OriginVerdict = "allow" | "foreign" | "missing";

export interface MutationRequestFacts {
  /** `Origin` header, verbatim. `null` when absent. */
  origin: string | null;
  /** `Sec-Fetch-Site`, a browser-only forbidden header. `null` when absent. */
  secFetchSite: string | null;
  /** `Referer` header, verbatim. `null` when absent. */
  referer: string | null;
  /** Request host (`X-Forwarded-Host` first, then `Host`), as the browser sent it. */
  host: string | null;
  /** Configured site origin, e.g. `https://forma.example`. */
  siteOrigin: string;
  /** Loopback origins are trusted only outside production. */
  allowLoopback: boolean;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

const parseUrl = (value: string | null): URL | null => {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
};

const isLoopbackHost = (hostname: string) =>
  LOOPBACK_HOSTS.has(hostname) || hostname.endsWith(".localhost");

/**
 * Decides whether a mutation request carries a verifiable same-origin signal.
 *
 * `Origin` wins when present. A cross-site attacker cannot forge it, and the
 * request host is set by the browser, so either match is proof. When `Origin`
 * is absent the browser-only `Sec-Fetch-Site` and `Referer` are the fallbacks.
 * Nothing else is accepted: a request with no browser evidence at all is
 * treated as unverifiable rather than trusted.
 */
export function checkMutationOrigin(facts: MutationRequestFacts): OriginVerdict {
  const site = parseUrl(facts.siteOrigin);
  const requestHost =
    facts.host && facts.host.length <= 255 ? facts.host.trim().toLowerCase() : null;

  const trusted = (url: URL): boolean => {
    if (site && url.origin === site.origin) return true;
    if (requestHost !== null && url.host.toLowerCase() === requestHost) return true;
    return facts.allowLoopback && isLoopbackHost(url.hostname);
  };

  if (facts.origin !== null) {
    // An opaque origin (sandboxed iframe, some redirects) is never trusted.
    if (facts.origin === "null") return "foreign";
    const url = parseUrl(facts.origin);
    if (!url) return "foreign";
    return trusted(url) ? "allow" : "foreign";
  }

  if (facts.secFetchSite === "same-origin") return "allow";

  const referer = parseUrl(facts.referer);
  if (referer && trusted(referer)) return "allow";

  return "missing";
}

// ---------------------------------------------------------------------------
// Rate limiting
// ---------------------------------------------------------------------------

export interface RateWindow {
  count: number;
  resetAt: number;
}

export interface RateRule {
  readonly limit: number;
  readonly windowMs: number;
}

/**
 * Per-action budgets. Generous enough that a real shopper never notices, tight
 * enough that a script cannot create hundreds of carts, orders, or sign-in
 * attempts. Prices, ownership and cart state are still re-derived server-side;
 * this only bounds volume.
 */
export const MUTATION_RATE_LIMITS = {
  "cart:add": { limit: 20, windowMs: 60_000 },
  "cart:update": { limit: 60, windowMs: 60_000 },
  "checkout:address": { limit: 15, windowMs: 5 * 60_000 },
  "checkout:shipping": { limit: 15, windowMs: 5 * 60_000 },
  "checkout:payment": { limit: 10, windowMs: 5 * 60_000 },
  "checkout:complete": { limit: 10, windowMs: 5 * 60_000 },
  "account:signin": { limit: 10, windowMs: 15 * 60_000 },
  "account:register": { limit: 5, windowMs: 60 * 60_000 },
  "account:signout": { limit: 20, windowMs: 60_000 },
  // Portrait Studio. A brief is a person-hours commitment, not a browse, so the
  // ceiling is low; the Medusa routes carry their own token buckets on top.
  "commission:create": { limit: 3, windowMs: 60 * 60_000 },
  "commission:upload": { limit: 20, windowMs: 10 * 60_000 },
  "commission:finalize": { limit: 30, windowMs: 10 * 60_000 },
  "commission:proof": { limit: 10, windowMs: 10 * 60_000 },
  "commission:delete": { limit: 10, windowMs: 10 * 60_000 },
  "commission:checkout": { limit: 10, windowMs: 10 * 60_000 },
  // Custom quotes (§9.5 item 2148's quote surface). Starting one is a brief, so
  // it is metered like a commission brief; the upload pair mirrors the
  // commission uploader's two halves. Accepting is a commercial commitment, so
  // it is metered like a proof decision; the card step is metered like the
  // checkout one it mirrors.
  "quote:create": { limit: 5, windowMs: 60 * 60_000 },
  "quote:upload": { limit: 20, windowMs: 10 * 60_000 },
  "quote:finalize": { limit: 30, windowMs: 10 * 60_000 },
  "quote:accept": { limit: 10, windowMs: 10 * 60_000 },
  "quote:payment": { limit: 10, windowMs: 5 * 60_000 },
  "quote:complete": { limit: 10, windowMs: 5 * 60_000 },
  // A review is written once per delivered line item, so the window is an hour
  // and the ceiling is the number of orders a person plausibly receives at once.
  // Its photos travel in the same submission and are covered by this budget.
  "review:submit": { limit: 5, windowMs: 60 * 60_000 },
  // Turning analytics off is rare and must not be racy; a repeat is idempotent.
  "analytics:consent": { limit: 10, windowMs: 10 * 60_000 },
  // One beacon per funnel step, with retries and two tabs in mind. This bounds
  // abuse of an unauthenticated endpoint that makes one outbound request; it is
  // not a per-event guarantee.
  "analytics:event": { limit: 120, windowMs: 60_000 },
  // Browser error reports. A broken page can loop, so the client itself caps at
  // ten per page; this bounds an unauthenticated endpoint that makes one
  // outbound request per accepted body.
  "errors:report": { limit: 60, windowMs: 60_000 },
} as const satisfies Record<string, RateRule>;

export type MutationBucket = keyof typeof MUTATION_RATE_LIMITS;

/**
 * Fixed-window counter. Pure so the window can be tested with an injected
 * clock; the caller owns the per-key map and the decision to reject.
 */
export function consumeRateWindow(
  window: RateWindow | undefined,
  now: number,
  rule: RateRule,
): { allowed: boolean; window: RateWindow; retryAfterMs: number } {
  if (!window || now >= window.resetAt) {
    return { allowed: true, window: { count: 1, resetAt: now + rule.windowMs }, retryAfterMs: 0 };
  }

  if (window.count >= rule.limit) {
    return { allowed: false, window, retryAfterMs: window.resetAt - now };
  }

  return {
    allowed: true,
    window: { count: window.count + 1, resetAt: window.resetAt },
    retryAfterMs: 0,
  };
}

/**
 * One client address for the throttle key, from the headers a proxy chain left
 * behind.
 *
 * `cf-connecting-ip` first: Cloudflare writes it at the edge and overwrites a
 * client copy, so it is the only header in this chain a visitor cannot choose —
 * as long as the origin is only reachable through Cloudflare.
 *
 * Then the **last** `x-forwarded-for` hop, not the first: Cloudflare and Caddy
 * both *append* the address they saw, so the last entry is the one the nearest
 * proxy observed and the first is whatever the client sent. XOR-ing this the
 * other way is a bypass that costs one header. Without Cloudflare in the path
 * the last hop is Caddy's peer, which is the visitor.
 *
 * `x-real-ip` last: `deploy/Caddyfile` sets it from `{remote_host}`, so it is
 * overwritten at the proxy like the others. It is only a fallback for a chain
 * that sets neither of the above.
 *
 * The rate limits keyed on this are a speed bump, not a quota (§8.7.3): an
 * origin reachable without Cloudflare lets a client choose all three, which is
 * a deployment problem (allowlist the Cloudflare ranges) rather than something
 * this function can fix.
 */
export function clientAddress(
  forwardedFor: string | null,
  realIp: string | null,
  cloudflareIp: string | null = null,
): string | null {
  const hops = (forwardedFor ?? "").split(",").map((hop) => hop.trim()).filter(Boolean)
  const candidates = [cloudflareIp, hops.at(-1) ?? null, realIp];
  for (const candidate of candidates) {
    const value = candidate?.trim();
    if (value && value.length <= 64) return value;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Idempotency keys
// ---------------------------------------------------------------------------

export const IDEMPOTENCY_COOKIE_NAME = "forma_request_keys";
export const IDEMPOTENCY_FIELD = "requestKey";
export const IDEMPOTENCY_KEY_TTL_MS = 10 * 60 * 1000;
export const IDEMPOTENCY_MAX_KEYS = 8;

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

export const isIdempotencyKey = (value: unknown): value is string =>
  typeof value === "string" && IDEMPOTENCY_KEY_PATTERN.test(value);

/**
 * `useSyncExternalStore` needs a server snapshot; `null` keeps the hidden field
 * out of prerendered HTML so no two visitors ever share a key.
 */
export const IDEMPOTENCY_KEY_SERVER: string | null = null;

/**
 * A fresh opaque key. `randomUUID` where available; otherwise 24 random bytes
 * in hex, which also satisfies the pattern (48 characters).
 */
export function newIdempotencyKey(): string {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.randomUUID === "function") return cryptoApi.randomUUID();
  const bytes = new Uint8Array(24);
  cryptoApi.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export interface IdempotencyRecord {
  key: string;
  usedAt: number;
}

/**
 * Drops expired keys oldest-first. A short window is enough: the replay this
 * defends against is a double submit or a retried redirect, not a replayed
 * request an hour later.
 */
export function pruneIdempotencyKeys(
  records: readonly IdempotencyRecord[],
  now: number,
): IdempotencyRecord[] {
  return records
    .filter(
      (record) =>
        Number.isFinite(record.usedAt) &&
        now - record.usedAt < IDEMPOTENCY_KEY_TTL_MS &&
        isIdempotencyKey(record.key),
    )
    .sort((a, b) => b.usedAt - a.usedAt);
}

/**
 * Records a key and reports whether it had already been used. A replayed key
 * must not repeat the mutation.
 */
export function registerIdempotencyKey(
  records: readonly IdempotencyRecord[],
  key: string,
  now: number,
): { replayed: boolean; records: IdempotencyRecord[] } {
  const live = pruneIdempotencyKeys(records, now);
  if (live.some((record) => record.key === key)) return { replayed: true, records: live };

  return {
    replayed: false,
    records: [{ key, usedAt: now }, ...live].slice(0, IDEMPOTENCY_MAX_KEYS),
  };
}

/** Tolerant reader for the cookie: anything malformed means "no memory". */
export function parseIdempotencyCookie(value: string | undefined): IdempotencyRecord[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is IdempotencyRecord =>
        typeof entry === "object" &&
        entry !== null &&
        typeof (entry as IdempotencyRecord).key === "string" &&
        typeof (entry as IdempotencyRecord).usedAt === "number",
    );
  } catch {
    return [];
  }
}

export function serializeIdempotencyRecords(records: readonly IdempotencyRecord[]): string {
  return JSON.stringify(records.map(({ key, usedAt }) => ({ key, usedAt })));
}

export function idempotencyCookieOptions(secure: boolean) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure,
    path: "/",
    maxAge: Math.ceil(IDEMPOTENCY_KEY_TTL_MS / 1000),
  };
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export type MutationRejection = "origin_rejected" | "rate_limited";

export class MutationRejectedError extends Error {
  readonly code: MutationRejection;

  constructor(code: MutationRejection) {
    // Codes only: no origin, address, cookie or cart id in a logged message.
    super(`Mutation rejected: ${code}`);
    this.name = "MutationRejectedError";
    this.code = code;
  }
}

/** Translation key for a rejected mutation, or null for a different failure. */
export function mutationErrorKey(error: unknown): string | null {
  if (!(error instanceof MutationRejectedError)) return null;
  return error.code === "rate_limited" ? "errorThrottled" : "errorGeneric";
}
