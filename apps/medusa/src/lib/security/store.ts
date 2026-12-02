import { randomBytes } from "node:crypto"

import { Redis } from "ioredis"

import {
  IDEMPOTENCY_INFLIGHT_TTL_MS,
  IDEMPOTENCY_RESULT_TTL_MS,
  consumeToken,
  idempotencyStorageKey,
  type TokenState,
} from "./policy"

/**
 * The executing half of the route hardening: token buckets and idempotency
 * claims, in Redis when it is reachable and in process memory otherwise.
 *
 * Redis is the right primary because the counters must be shared: the §8.7.3 I
 * limits are per customer and per address, and a per-process map would let a
 * client multiply its budget by the instance count. The memory fallback is
 * deliberately degraded rather than fail-open-silent: it is logged once a
 * minute as `SECURITY_STORE_DEGRADED`, and a single instance still enforces the
 * budgets. That is the same honest position the storefront's Server Actions
 * take, and it is recorded in PLAN §9.6.
 *
 * Two properties this file has to hold, both found in review:
 *
 * 1. **The two kinds of state have different failure modes.** A token bucket may
 *    degrade to a per-process map (a local budget is still a budget, and a Redis
 *    outage must not 500 a read). An idempotency claim may not: a claim Redis
 *    knows about but this process does not would be claimed fresh on retry and
 *    re-run the handler. So tokens fall back, claims fail closed with
 *    `unavailable`.
 * 2. **A completion belongs to the claim that made it.** A handler that
 *    outlives the 60 s pending TTL lets a duplicate take the key; the first
 *    request's late release must not delete the second one's successful record.
 *    Every write is therefore conditional on the per-claim nonce.
 */

export interface TokenBucketRequest {
  key: string
  /** Allowed requests per window for this key. */
  allowance: number
  windowMs: number
  /** Burst capacity. */
  capacity: number
}

export interface TokenBucketResult {
  allowed: boolean
  retryAfterMs: number
}

export type IdempotencyOutcome =
  | { outcome: "fresh"; nonce: string }
  | { outcome: "inflight" }
  | { outcome: "reused" }
  | { outcome: "replay"; status: number; body: unknown }
  /**
   * The shared claim store could not be read. Replaying is only safe when the
   * store is authoritative, so the caller refuses the mutation rather than
   * guessing — a duplicate commission costs an artist's work, a 503 costs a
   * retry.
   */
  | { outcome: "unavailable" }

interface IdempotencyRecord {
  fingerprint: string
  state: "pending" | "done"
  status?: number
  body?: unknown
}

interface Store {
  takeTokens(request: TokenBucketRequest): Promise<TokenBucketResult>
  claim(key: string, value: string, ttlMs: number): Promise<boolean>
  read(key: string): Promise<string | null>
  /** Writes only when the stored value still belongs to `nonce`. */
  complete(key: string, nonce: string, value: string, ttlMs: number): Promise<boolean>
  /** Deletes only when the stored value still belongs to `nonce`. */
  remove(key: string, nonce: string): Promise<boolean>
  /** Extends the TTL only when the stored value still belongs to `nonce`. */
  extend(key: string, nonce: string, ttlMs: number): Promise<boolean>
  close(): Promise<void>
}

// ---------------------------------------------------------------------------
// Token bucket script — the pure decision, atomically
// ---------------------------------------------------------------------------

/**
 * Must stay behaviourally identical to `consumeToken` in `./policy.ts`: clamp to
 * capacity, refill at `allowance/windowMs`, refuse without consuming, and
 * report the milliseconds until one token exists.
 *
 * The state lives in a hash with a TTL of two windows, so an idle key expires
 * on its own instead of leaking one key per customer forever.
 */
const TOKEN_BUCKET_SCRIPT = `
local key = KEYS[1]
local capacity = tonumber(ARGV[1])
local refillPerMs = tonumber(ARGV[2])
local now = tonumber(ARGV[3])
local ttlMs = tonumber(ARGV[4])

local data = redis.call("HMGET", key, "tokens", "updated_at")
local tokens = tonumber(data[1])
local updatedAt = tonumber(data[2])

if tokens == nil or updatedAt == nil then
  tokens = capacity
  updatedAt = now
end

local elapsed = now - updatedAt
if elapsed < 0 then elapsed = 0 end
tokens = tokens + elapsed * refillPerMs
if tokens > capacity then tokens = capacity end

local allowed = 0
local retryAfterMs = 0
if tokens >= 1 then
  tokens = tokens - 1
  allowed = 1
else
  local missing = 1 - tokens
  retryAfterMs = math.ceil(missing / refillPerMs)
  if retryAfterMs < 1 then retryAfterMs = 1 end
end

redis.call("HSET", key, "tokens", tostring(tokens), "updated_at", tostring(now))
redis.call("PEXPIRE", key, ttlMs)

return {allowed, retryAfterMs}
`

/** Compare-and-set on the claim nonce that prefixes the stored value. */
const COMPLETE_IF_MATCH_SCRIPT = `
local current = redis.call("GET", KEYS[1])
if not current then return 0 end
if string.sub(current, 1, string.len(ARGV[1])) ~= ARGV[1] then return 0 end
redis.call("SET", KEYS[1], ARGV[2], "PX", ARGV[3])
return 1
`

/** Compare-and-expire on the claim nonce. */
const EXTEND_IF_MATCH_SCRIPT = `
local current = redis.call("GET", KEYS[1])
if not current then return 0 end
if string.sub(current, 1, string.len(ARGV[1])) ~= ARGV[1] then return 0 end
redis.call("PEXPIRE", KEYS[1], ARGV[2])
return 1
`

/** Compare-and-delete on the claim nonce. */
const REMOVE_IF_MATCH_SCRIPT = `
local current = redis.call("GET", KEYS[1])
if not current then return 0 end
if string.sub(current, 1, string.len(ARGV[1])) ~= ARGV[1] then return 0 end
redis.call("DEL", KEYS[1])
return 1
`

// ---------------------------------------------------------------------------
// Memory fallback
// ---------------------------------------------------------------------------

const MAX_MEMORY_ENTRIES = 10_000
const MEMORY_TOKEN_TTL_MS = 2 * 60 * 60 * 1000

const memoryTokens = new Map<string, TokenState>()
const memoryValues = new Map<string, { value: string; expiresAt: number }>()

/**
 * Drops expired entries, then the oldest live ones, until both maps are back
 * under the cap. Pruning only when nothing was expired let a burst of distinct
 * keys grow either map without bound.
 */
let lastPruneAt = 0
const PRUNE_INTERVAL_MS = 30_000

/**
 * Pruning is throttled: it walks both maps, and doing that on every token or
 * claim in the degraded path costs up to ~20 k iterations per request for no
 * benefit — an expired entry that lingers 30 s is still treated as expired by
 * `readMemoryValue` and by `consumeToken`'s own freshness logic.
 */
function pruneMemory(now: number) {
  if (now - lastPruneAt < PRUNE_INTERVAL_MS && memoryValues.size <= MAX_MEMORY_ENTRIES && memoryTokens.size <= MAX_MEMORY_ENTRIES) {
    return
  }
  lastPruneAt = now
  for (const [key, entry] of memoryValues) {
    if (entry.expiresAt <= now) memoryValues.delete(key)
  }
  for (const [key, state] of memoryTokens) {
    if (now - state.updatedAt > MEMORY_TOKEN_TTL_MS) memoryTokens.delete(key)
  }

  const trim = <V>(map: Map<string, V>) => {
    while (map.size > MAX_MEMORY_ENTRIES) {
      const oldest = map.keys().next()
      if (oldest.done) return
      map.delete(oldest.value)
    }
  }

  trim(memoryValues)
  trim(memoryTokens)
}

/**
 * Writing through `Map.set` on an existing key keeps its original insertion
 * position, so eviction by insertion order would drop the busiest bucket first
 * and hand it a fresh burst. Every write deletes first so the order tracks use.
 */
function setMemoryValue(key: string, value: string, expiresAt: number) {
  memoryValues.delete(key)
  memoryValues.set(key, { value, expiresAt })
}

function setMemoryToken(key: string, state: TokenState) {
  memoryTokens.delete(key)
  memoryTokens.set(key, state)
}

function readMemoryValue(key: string): string | null {
  const entry = memoryValues.get(key)
  if (!entry) return null
  if (entry.expiresAt <= Date.now()) {
    memoryValues.delete(key)
    return null
  }
  return entry.value
}

const memoryStore: Store = {
  async takeTokens(request) {
    const now = Date.now()
    pruneMemory(now)
    const decision = consumeToken(
      memoryTokens.get(request.key),
      now,
      request.allowance,
      request.windowMs,
      request.capacity,
    )
    setMemoryToken(request.key, decision.state)
    return { allowed: decision.allowed, retryAfterMs: decision.retryAfterMs }
  },

  async claim(key, value, ttlMs) {
    const now = Date.now()
    pruneMemory(now)
    const existing = memoryValues.get(key)
    if (existing && existing.expiresAt > now) return false
    setMemoryValue(key, value, now + ttlMs)
    return true
  },

  async read(key) {
    return readMemoryValue(key)
  },

  async complete(key, nonce, value, ttlMs) {
    // No `await` between the ownership check and the write: the Redis script is
    // atomic, and a microtask gap here would let an expired record be replaced.
    const current = readMemoryValue(key)
    if (current === null || !ownsClaim(current, nonce)) return false
    pruneMemory(Date.now())
    setMemoryValue(key, value, Date.now() + ttlMs)
    return true
  },

  async remove(key, nonce) {
    const current = readMemoryValue(key)
    if (current === null || !ownsClaim(current, nonce)) return false
    memoryValues.delete(key)
    return true
  },

  async extend(key, nonce, ttlMs) {
    const entry = memoryValues.get(key)
    if (!entry || entry.expiresAt <= Date.now()) return false
    if (!ownsClaim(entry.value, nonce)) return false
    entry.expiresAt = Date.now() + ttlMs
    return true
  },

  async close() {
    memoryValues.clear()
    memoryTokens.clear()
  },
}

function ownsClaim(value: string, nonce: string): boolean {
  return value.startsWith(`${nonce}|`)
}

// ---------------------------------------------------------------------------
// Redis primary
// ---------------------------------------------------------------------------

function createRedisStore(redisUrl: string): Store {
  const client = new Redis(redisUrl, {
    // A hung Redis must not hang a request: a command that outlives this budget
    // falls back to the process-local store.
    commandTimeout: 1000,
    maxRetriesPerRequest: 1,
    // Queue the first commands until the connection is ready. Upstash over TLS
    // takes ~200 ms to handshake, and failing instantly there would leave every
    // request on the degraded path.
    enableOfflineQueue: true,
    enableReadyCheck: true,
  })

  // ioredis emits `error` on every reconnect attempt; without a listener the
  // process would crash. The store degrades to memory instead.
  client.on("error", () => {
    degraded("SECURITY_STORE_UNAVAILABLE")
  })

  return {
    async takeTokens(request) {
      const ttlMs = Math.max(request.windowMs * 2, 60_000)
      const raw = (await client.eval(
        TOKEN_BUCKET_SCRIPT,
        1,
        request.key,
        String(request.capacity),
        String(request.allowance / request.windowMs),
        String(Date.now()),
        String(ttlMs),
      )) as [number | string, number | string]

      return {
        allowed: Number(raw[0]) === 1,
        retryAfterMs: Number(raw[1]) || 0,
      }
    },

    async claim(key, value, ttlMs) {
      const result = await client.set(key, value, "PX", ttlMs, "NX")
      return result === "OK"
    },

    async read(key) {
      return client.get(key)
    },

    async complete(key, nonce, value, ttlMs) {
      const result = await client.eval(
        COMPLETE_IF_MATCH_SCRIPT,
        1,
        key,
        `${nonce}|`,
        value,
        String(ttlMs),
      )
      return Number(result) === 1
    },

    async remove(key, nonce) {
      const result = await client.eval(REMOVE_IF_MATCH_SCRIPT, 1, key, `${nonce}|`)
      return Number(result) === 1
    },

    async extend(key, nonce, ttlMs) {
      const result = await client.eval(
        EXTEND_IF_MATCH_SCRIPT,
        1,
        key,
        `${nonce}|`,
        String(ttlMs),
      )
      return Number(result) === 1
    },

    async close() {
      await client.quit()
    },
  }
}

let store: Store | null = null
let lastDegradedAt = 0

function degraded(code: string) {
  const now = Date.now()
  if (now - lastDegradedAt < 60_000) return
  lastDegradedAt = now
  // Code only: no URL, no key, no token ever reaches the log. The two halves of
  // this store fail differently, so the message names only the one that degrades.
  console.warn(`[security] ${code} — rate limits fall back to process memory; idempotency claims fail closed.`)
}

function activeStore(): Store {
  if (store) return store

  const redisUrl = process.env.REDIS_URL?.trim()
  if (!redisUrl) {
    degraded("SECURITY_REDIS_NOT_CONFIGURED")
    store = memoryStore
    return store
  }

  store = createRedisStore(redisUrl)
  return store
}

/**
 * Token buckets may fall back to memory: a per-process budget is still a budget,
 * and a Redis outage must not turn a metered route into a 500.
 */
async function run<T>(operation: (target: Store) => Promise<T>): Promise<T> {
  const primary = activeStore()
  if (primary === memoryStore) return operation(memoryStore)

  try {
    return await operation(primary)
  } catch {
    degraded("SECURITY_STORE_UNAVAILABLE")
    return operation(memoryStore)
  }
}

/**
 * Idempotency may **not** fall back to memory.
 *
 * A claim that Redis knows about but this process does not would be claimed
 * fresh from a local map on retry and re-run the handler — a duplicate
 * commission. Latching the fallback only moved the window: an unrelated failure
 * put every later claim on memory for a minute, including a retry of a claim
 * that was still live in Redis. So a failed idempotency read fails closed
 * instead, and the caller answers 503 with `Retry-After`. When Redis is down
 * Medusa's workflow engine is down too, so nothing is being refused that could
 * have run.
 */
async function runStrict<T>(operation: (target: Store) => Promise<T>): Promise<T> {
  const primary = activeStore()
  if (primary === memoryStore) {
    // No Redis configured at all (a unit-test or a single-process CLI): the
    // memory store is the only store and is authoritative for this process.
    return operation(memoryStore)
  }
  return operation(primary)
}

/** Best-effort write once the response is already on the wire. */
async function runWrite<T>(operation: (target: Store) => Promise<T>): Promise<T | null> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await runStrict(operation)
    } catch {
      if (attempt === 2) {
        degraded("IDEMPOTENCY_RECORD_WRITE_FAILED")
        return null
      }
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// Public surface
// ---------------------------------------------------------------------------

export async function takeTokens(
  requests: readonly TokenBucketRequest[],
): Promise<TokenBucketResult> {
  let retryAfterMs = 0

  for (const request of requests) {
    const result = await run((target) => target.takeTokens(request))
    if (!result.allowed) {
      retryAfterMs = Math.max(retryAfterMs, result.retryAfterMs)
    }
  }

  // Every key is charged, even when an earlier one refused: a client that is
  // over the address budget must not get free customer-budget requests.
  return { allowed: retryAfterMs === 0, retryAfterMs }
}

export async function claimIdempotency(input: {
  customerId: string
  key: string
  fingerprint: string
}): Promise<IdempotencyOutcome> {
  const storageKey = idempotencyStorageKey(input.customerId, input.key)
  const nonce = randomBytes(12).toString("hex")
  const pending: IdempotencyRecord = { fingerprint: input.fingerprint, state: "pending" }

  let claimed: boolean
  let stored: string | null

  try {
    claimed = await runStrict((target) =>
      target.claim(storageKey, encode(nonce, pending), IDEMPOTENCY_INFLIGHT_TTL_MS),
    )
    stored = claimed ? null : await runStrict((target) => target.read(storageKey))
  } catch {
    degraded("SECURITY_STORE_UNAVAILABLE")
    return { outcome: "unavailable" }
  }

  if (claimed) return { outcome: "fresh", nonce }

  const record = decode(stored)

  // A row we cannot read: treat as in flight so the client retries rather than
  // re-running a create.
  if (!record) return { outcome: "inflight" }

  if (record.fingerprint !== input.fingerprint) return { outcome: "reused" }

  if (record.state === "done" && typeof record.status === "number") {
    return { outcome: "replay", status: record.status, body: record.body }
  }

  return { outcome: "inflight" }
}

export async function completeIdempotency(input: {
  customerId: string
  key: string
  fingerprint: string
  nonce: string
  status: number
  body: unknown
}): Promise<boolean> {
  const record: IdempotencyRecord = {
    fingerprint: input.fingerprint,
    state: "done",
    status: input.status,
    body: input.body,
  }

  const written = await runWrite((target) =>
    target.complete(
      idempotencyStorageKey(input.customerId, input.key),
      input.nonce,
      encode(input.nonce, record),
      IDEMPOTENCY_RESULT_TTL_MS,
    ),
  )
  return written === true
}

/**
 * Gives the key back after a non-2xx outcome — and only if this request still
 * owns it. A refusal (a stale version, an unpublished variant, a backend
 * hiccup) must not consume the key, or the client's corrected retry would be
 * answered as a replay of the failure; a late failure must not delete a record
 * another request has since completed.
 */
export async function releaseIdempotency(input: {
  customerId: string
  key: string
  nonce: string
}): Promise<boolean> {
  const removed = await runWrite((target) =>
    target.remove(idempotencyStorageKey(input.customerId, input.key), input.nonce),
  )
  return removed === true
}

/**
 * Last resort when the completion write cannot be made: keep the pending record
 * alive for the full result TTL so a later retry is answered 409
 * `IDEMPOTENCY_REQUEST_IN_PROGRESS` instead of silently re-running the mutation.
 * The client cannot recover the original response, but it can see the resource —
 * a duplicate commission is worse than an unclear one.
 */
export async function extendIdempotency(input: {
  customerId: string
  key: string
  nonce: string
}): Promise<boolean> {
  const extended = await runWrite((target) =>
    target.extend(
      idempotencyStorageKey(input.customerId, input.key),
      input.nonce,
      IDEMPOTENCY_RESULT_TTL_MS,
    ),
  )
  return extended === true
}

function encode(nonce: string, record: IdempotencyRecord): string {
  return `${nonce}|${JSON.stringify(record)}`
}

function decode(value: string | null): IdempotencyRecord | null {
  if (!value) return null
  // A record written before the per-claim nonce was introduced is bare JSON. It
  // is read (and replayed) but never matched by `complete`/`remove`, which is
  // the correct outcome: nothing can claim to own it.
  const separator = value.startsWith("{") ? -1 : value.indexOf("|")
  if (separator === 0) return null
  try {
    const parsed: unknown = JSON.parse(separator < 0 ? value : value.slice(separator + 1))
    if (typeof parsed !== "object" || parsed === null) return null
    const record = parsed as Partial<IdempotencyRecord>
    if (typeof record.fingerprint !== "string") return null
    if (record.state !== "pending" && record.state !== "done") return null
    return record as IdempotencyRecord
  } catch {
    return null
  }
}

/**
 * Single-use claim for a signed worker request's nonce (§8.7.3 E9).
 *
 * Fails **closed**, unlike the token buckets: a nonce this process cannot
 * remember is not a nonce, and replay protection is the whole point of it. When
 * Redis is down, Medusa's workflow engine is down too — nothing is refused here
 * that could have run. With no Redis configured at all (a CLI or a unit test)
 * the in-process store is authoritative for that process and answers normally.
 */
export async function claimReplayNonce(input: {
  namespace: string
  nonce: string
  ttlMs: number
}): Promise<"claimed" | "replayed" | "unavailable"> {
  const key = `security:nonce:${input.namespace}:${input.nonce}`
  try {
    const claimed = await runStrict((target) => target.claim(key, input.nonce, input.ttlMs))
    return claimed ? "claimed" : "replayed"
  } catch {
    degraded("SECURITY_STORE_UNAVAILABLE")
    return "unavailable"
  }
}

/** Test seam: closes the cached client so a verifier can start clean. */
export async function resetSecurityStoreForTesting(): Promise<void> {
  const current = store
  store = null
  if (current && current !== memoryStore) {
    try {
      await current.close()
    } catch {
      // A client that cannot close is already unusable; nothing to recover.
    }
  }
}
