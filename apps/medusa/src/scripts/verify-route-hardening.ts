import { createHmac } from "node:crypto"

import { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import {
  COMMISSION_BODY_LIMITS,
  COMMISSION_RATE_LIMITS,
  QUOTE_BODY_LIMITS,
  checkOrigin,
  consumeToken,
  clientAddressKey,
  idempotencyAppliesTo,
  idempotencyFingerprint,
  isIdempotencyKey,
  normalisePath,
  quoteRateBucketFor,
  rateBucketFor,
  rateLimitKeys,
} from "../lib/security/policy"
import { sendCommissionError } from "../lib/commissions/http"
import { COMMISSIONS_MODULE } from "../modules/commissions"
import { SOURCE_PHOTO_CONSENT } from "../config/commission-consent"
import {
  COMMISSION_BODY_PARSER_ROUTES,
  COMMISSION_STORE_ROUTE_MATCHER,
  QUOTE_BODY_PARSER_ROUTES,
  QUOTE_FAILURE_BODY_PARSER_ROUTES,
  QUOTE_STORE_ROUTE_MATCHER,
} from "../api/middlewares"
import {
  claimIdempotency,
  completeIdempotency,
  extendIdempotency,
  releaseIdempotency,
  takeTokens,
} from "../lib/security/store"

/* eslint-disable no-console */

/**
 * `pnpm --dir apps/medusa verify:route-hardening`
 *
 * Proves the §9.6 route-protection item — per-customer/IP rate limits,
 * exact-Origin/CSRF, idempotency keys and request-size caps — in two layers.
 *
 * Static layer: the pure decisions (`policy.ts`) — path→budget mapping, token
 * bucket arithmetic, the origin matrix, key format and fingerprint, body caps —
 * plus the real store's token bucket against whatever Redis this checkout uses.
 *
 * HTTP layer: the middleware as wired in `src/api/middlewares.ts`, against a
 * running `medusa develop` (default `http://localhost:9000`, override with
 * `MEDUSA_VERIFY_URL`). It mints customer JWTs signed with the API's own
 * `JWT_SECRET` instead of registering customers: the routes authorize on
 * `auth_context`, and a synthetic actor keeps the auth tables clean. Every
 * fixture it does create (commissions with the `cus_rverify` owner prefix) is
 * deleted at the start and the end of the run.
 *
 * The 401 and 409 codes below are the durable ones — they must keep answering
 * `401`/`429`/`403`/`413` with these bodies, not with Medusa's generic error
 * text.
 */

const OWNER_PREFIX = "cus_rverify"

const CREATE_BODY = {
  subject_type: "portrait-bust",
  style_key: "classic",
  size_key: "medium",
  finish_key: "matte",
  source_photo_consent: {
    accepted: true,
    consent_version: SOURCE_PHOTO_CONSENT.version,
  },
}

type Json = Record<string, unknown>

interface HttpResult {
  status: number
  headers: Headers
  body: Json | null
  text: string
}

export default async function verifyRouteHardening({ container }: ExecArgs) {
  const failures: string[] = []
  let passes = 0

  const pass = (name: string) => {
    passes += 1
    console.log(`  ok   ${name}`)
  }
  const fail = (name: string, detail: string) => {
    failures.push(`${name}: ${detail}`)
    console.log(`  FAIL ${name} — ${detail}`)
  }
  const assert = (name: string, condition: boolean, detail = "") => {
    if (condition) pass(name)
    else fail(name, detail || "assertion failed")
  }
  const assertEqual = <T>(name: string, actual: T, expected: T) => {
    assert(name, Object.is(actual, expected), `expected ${String(expected)}, got ${String(actual)}`)
  }

  // -------------------------------------------------------------------------
  // Static: path → budget
  // -------------------------------------------------------------------------

  console.log("\nstatic: rate-limit bucket mapping")
  assertEqual(
    "POST collection is the create budget",
    rateBucketFor("POST", "/store/custom/commissions"),
    "commission:create",
  )
  assertEqual(
    "query string and trailing slash do not change the bucket",
    rateBucketFor("POST", "/store/custom/commissions/?x=1"),
    "commission:create",
  )
  assertEqual(
    "upload-intents is its own budget",
    rateBucketFor("POST", "/store/custom/commissions/com_1/assets/upload-intents"),
    "commission:upload-intent",
  )
  assertEqual(
    "finalize is its own budget",
    rateBucketFor("POST", "/store/custom/commissions/com_1/assets/asset_1/finalize"),
    "commission:finalize",
  )
  assertEqual(
    "checkout deposit is the checkout budget",
    rateBucketFor("POST", "/store/custom/commissions/com_1/checkout/deposit"),
    "commission:checkout",
  )
  assertEqual(
    "checkout balance is the checkout budget",
    rateBucketFor("POST", "/store/custom/commissions/com_1/checkout/balance"),
    "commission:checkout",
  )
  assertEqual(
    "proof approval is metered",
    rateBucketFor("POST", "/store/custom/commissions/com_1/proof/approval"),
    "commission:proof",
  )
  assertEqual(
    "deleting a photograph is its own budget",
    rateBucketFor("DELETE", "/store/custom/commissions/com_1/assets/asset_1"),
    "commission:delete",
  )
  assertEqual(
    "the asset-content read stays unmetered by the delete budget",
    rateBucketFor("GET", "/store/custom/commissions/assets/0f3b8c1e-5a64-4b8e-9a51-6f0f0d5f1a2b/content"),
    null,
  )
  assertEqual("GET is not metered", rateBucketFor("GET", "/store/custom/commissions"), null)
  assertEqual(
    "an unknown child of the family is not silently given a budget",
    rateBucketFor("POST", "/store/custom/commissions/com_1/something-new"),
    null,
  )
  assertEqual(
    "a lookalike prefix is not the family",
    rateBucketFor("POST", "/store/custom/commissionsXYZ"),
    null,
  )
  assertEqual(
    "the parent custom route is out of scope",
    rateBucketFor("POST", "/store/custom/quote"),
    null,
  )

  // -------------------------------------------------------------------------
  // Static: token bucket arithmetic
  // -------------------------------------------------------------------------

  console.log("\nstatic: token bucket")
  const rule = COMMISSION_RATE_LIMITS["commission:create"]

  let state = consumeToken(undefined, 0, rule.perCustomer, rule.windowMs, rule.burst)
  assertEqual("a fresh bucket allows the first request", state.allowed, true)
  assertEqual("a fresh bucket starts at burst-1", state.state.tokens, rule.burst - 1)

  state = consumeToken(state.state, 0, rule.perCustomer, rule.windowMs, rule.burst)
  state = consumeToken(state.state, 0, rule.perCustomer, rule.windowMs, rule.burst)
  assertEqual("the burst is exactly the capacity", state.allowed, true)

  const refused = consumeToken(state.state, 0, rule.perCustomer, rule.windowMs, rule.burst)
  assertEqual("one request past the burst is refused", refused.allowed, false)
  assert(
    "a refusal reports a positive retryAfterMs",
    refused.retryAfterMs > 0,
    String(refused.retryAfterMs),
  )
  assertEqual(
    "a refusal does not consume the state (same tokens)",
    refused.state.tokens,
    state.state.tokens,
  )

  const oneHourLater = consumeToken(
    { tokens: 0, updatedAt: 0 },
    rule.windowMs,
    rule.perCustomer,
    rule.windowMs,
    rule.burst,
  )
  assertEqual("one window refills the full allowance, clamped to the burst", oneHourLater.allowed, true)
  assert("a refill never exceeds the burst capacity", oneHourLater.state.tokens <= rule.burst)

  const backInTime = consumeToken({ tokens: 0, updatedAt: 1000 }, 0, rule.perCustomer, rule.windowMs, rule.burst)
  assertEqual("a clock that steps backwards mints no tokens", backInTime.allowed, false)

  assertEqual(
    "the customer and address budgets are distinct keys",
    new Set(rateLimitKeys("commission:create", "cus_1", "203.0.113.9").map((entry) => entry.key)).size,
    2,
  )

  // -------------------------------------------------------------------------
  // Static: origin matrix
  // -------------------------------------------------------------------------

  console.log("\nstatic: origin/CSRF matrix")
  const allowlist = ["https://forma.example", "http://localhost:3000"]

  assertEqual(
    "server-to-server (no Origin, no cookie) is allowed",
    checkOrigin({ origin: null, allowlist, cookieAuthenticated: false, allowLoopback: false }),
    "allow",
  )
  assertEqual(
    "cookie-authenticated with no Origin fails closed",
    checkOrigin({ origin: null, allowlist, cookieAuthenticated: true, allowLoopback: false }),
    "missing",
  )
  assertEqual(
    "an exact allowlisted origin is allowed",
    checkOrigin({
      origin: "https://forma.example",
      allowlist,
      cookieAuthenticated: true,
      allowLoopback: false,
    }),
    "allow",
  )
  assertEqual(
    "the opaque null origin is always foreign",
    checkOrigin({ origin: "null", allowlist, cookieAuthenticated: true, allowLoopback: false }),
    "foreign",
  )
  assertEqual(
    "a foreign origin is refused",
    checkOrigin({
      origin: "https://evil.example",
      allowlist,
      cookieAuthenticated: true,
      allowLoopback: false,
    }),
    "foreign",
  )
  assertEqual(
    "a suffix match is not an exact match",
    checkOrigin({
      origin: "https://forma.example.evil.test",
      allowlist,
      cookieAuthenticated: false,
      allowLoopback: false,
    }),
    "foreign",
  )
  assertEqual(
    "a subdomain is not the allowlisted origin",
    checkOrigin({
      origin: "https://app.forma.example",
      allowlist,
      cookieAuthenticated: false,
      allowLoopback: false,
    }),
    "foreign",
  )
  assertEqual(
    "scheme matters (http is not https)",
    checkOrigin({
      origin: "http://forma.example",
      allowlist,
      cookieAuthenticated: false,
      allowLoopback: false,
    }),
    "foreign",
  )
  assertEqual(
    "loopback is trusted only outside production",
    checkOrigin({
      origin: "http://localhost:3001",
      allowlist,
      cookieAuthenticated: false,
      allowLoopback: true,
    }),
    "allow",
  )
  assertEqual(
    "a non-http origin is refused",
    checkOrigin({
      origin: "file://",
      allowlist,
      cookieAuthenticated: false,
      allowLoopback: true,
    }),
    "foreign",
  )

  // -------------------------------------------------------------------------
  // Static: idempotency + body caps
  // -------------------------------------------------------------------------

  console.log("\nstatic: idempotency keys and body caps")
  assert("a 32-character URL-safe key is valid", isIdempotencyKey("a".repeat(32)))
  assert("a uuid v4 is a valid key", isIdempotencyKey("3f2504e0-4f89-11d3-9a0c-0305e82c3301"))
  assert("a 15-character key is refused", !isIdempotencyKey("a".repeat(15)))
  assert("a key with a space is refused", !isIdempotencyKey("not a key at all 1234"))
  assert("a key over 64 characters is refused", !isIdempotencyKey("a".repeat(65)))

  const fpA = idempotencyFingerprint("POST", "/store/custom/commissions", { b: 1, a: 2 })
  const fpB = idempotencyFingerprint("POST", "/store/custom/commissions", { a: 2, b: 1 })
  assertEqual("key order in the body does not change the fingerprint", fpA, fpB)
  assert(
    "a different body changes the fingerprint",
    idempotencyFingerprint("POST", "/store/custom/commissions", { a: 2, b: 2 }) !== fpA,
  )
  assert(
    "a different path changes the fingerprint",
    idempotencyFingerprint("POST", "/store/custom/commissions/x", { a: 2, b: 1 }) !== fpA,
  )

  // A route cap that misses `/commissions/` hands the request to the framework's
  // 100 KB default parser instead — verified live before this assertion existed.
  const BODY_CAP_SAMPLES = [
    "/store/custom/commissions",
    "/store/custom/commissions/com_1/assets/upload-intents",
    "/store/custom/commissions/com_1/assets/asset_1/finalize",
    "/store/custom/commissions/com_1/checkout/deposit",
    "/store/custom/commissions/com_1/proof/approval",
  ]
  assertEqual("one body cap per mutation", COMMISSION_BODY_PARSER_ROUTES.length, BODY_CAP_SAMPLES.length)
  COMMISSION_BODY_PARSER_ROUTES.forEach((route, index) => {
    const sample = BODY_CAP_SAMPLES[index]!
    assert(`body cap ${index} matches its path`, route.matcher.test(sample), sample)
    assert(`body cap ${index} matches the trailing-slash form`, route.matcher.test(`${sample}/`), `${sample}/`)
  })

  assertEqual("the create body cap is 16kb", COMMISSION_BODY_LIMITS.create, "16kb")

  // Express serves routes case-insensitively, so every matcher must agree with
  // that or a case variant reaches the handler with no guard at all.
  COMMISSION_BODY_PARSER_ROUTES.forEach((route, index) => {
    const sample = BODY_CAP_SAMPLES[index]!
    assert(`body cap ${index} matches the upper-case form`, route.matcher.test(sample.toUpperCase()), sample)
  })
  assertEqual(
    "the auth matcher is case-insensitive",
    COMMISSION_STORE_ROUTE_MATCHER.test("/STORE/CUSTOM/COMMISSIONS/com_1/proof/approval"),
    true,
  )
  assertEqual(
    "the auth matcher still refuses a lookalike prefix",
    COMMISSION_STORE_ROUTE_MATCHER.test("/STORE/CUSTOM/COMMISSIONSXYZ"),
    false,
  )
  assertEqual("an upper-case path still resolves its budget", rateBucketFor("POST", "/STORE/CUSTOM/COMMISSIONS"), "commission:create")

  assertEqual(
    "a GET never replays from a stored snapshot",
    idempotencyAppliesTo("GET", "/store/custom/commissions/com_1"),
    false,
  )
  assertEqual(
    "a create may be replayed",
    idempotencyAppliesTo("POST", "/store/custom/commissions"),
    true,
  )
  assertEqual(
    "an upload intent is not stored (its body is a presigned URL)",
    idempotencyAppliesTo("POST", "/store/custom/commissions/com_1/assets/upload-intents"),
    false,
  )
  assertEqual(
    "a finalize may still be replayed",
    idempotencyAppliesTo("POST", "/store/custom/commissions/com_1/assets/asset_1/finalize"),
    true,
  )
  assertEqual(
    "a deposit checkout is not stored (its body carries a client secret)",
    idempotencyAppliesTo("POST", "/store/custom/commissions/com_1/checkout/deposit"),
    false,
  )
  assertEqual(
    "the address key is stable",
    clientAddressKey("203.0.113.5"),
    clientAddressKey("  203.0.113.5 "),
  )
  assert(
    "the address key is hashed, not the address",
    !clientAddressKey("203.0.113.5").includes("203.0.113.5"),
  )
  assert(
    "an over-long attacker-controlled address still gets a key",
    clientAddressKey("x".repeat(500)).length === 32,
  )
  assertEqual("a missing address falls back to one shared bucket", clientAddressKey(null), "unknown")

  // Medusa ids are ULIDs (upper-case), so the fingerprint must keep case while
  // ignoring the query string and trailing slashes.
  const fpUpper = idempotencyFingerprint("POST", "/store/custom/commissions/com_01JABCDEF/assets/upload-intents", {})
  const fpLower = idempotencyFingerprint("POST", "/store/custom/commissions/com_01jabcdef/assets/upload-intents", {})
  assert("the fingerprint keeps the id's case", fpUpper !== fpLower)
  assertEqual(
    "the fingerprint ignores a query string and a trailing slash",
    idempotencyFingerprint("POST", "/store/custom/commissions/?a=1", {}),
    idempotencyFingerprint("POST", "/store/custom/commissions", {}),
  )

  // Any run of trailing slashes must still reach the route cap.
  COMMISSION_BODY_PARSER_ROUTES.forEach((route, index) => {
    const sample = BODY_CAP_SAMPLES[index]!
    assert(`body cap ${index} matches the bare form`, route.matcher.test(sample), sample)
    assert(`body cap ${index} matches a double trailing slash`, route.matcher.test(`${sample}//`), `${sample}//`)
  })

  assertEqual(
    "an over-limit checkout is still outside the replay surface",
    idempotencyAppliesTo("POST", "/store/custom/commissions/com_1/checkout/balance"),
    false,
  )
  assertEqual("the finalize body cap is 8kb", COMMISSION_BODY_LIMITS.finalize, "8kb")

  // A missing private-storage configuration is a deployment gap, not a bad
  // request: the shared error boundary must answer 503 with one stable code and
  // none of the env detail, on every customer route that uses it.
  const capture = () => {
    const captured = { status: 0, body: null as Json | null }
    const res = {
      status(code: number) {
        captured.status = code
        return this
      },
      json(body: Json) {
        captured.body = body
        return this
      },
    }
    return { res, captured }
  }

  {
    const { res, captured } = capture()
    sendCommissionError(res as never, {
      type: "invalid_data",
      message:
        "MEDIA_NOT_CONFIGURED: missing or placeholder R2_PRIVATE_ENDPOINT, R2_UPLOAD_QUARANTINE_ACCESS_KEY_ID",
    })
    assertEqual("an unconfigured media store answers 503", captured.status, 503)
    assertEqual(
      "the 503 carries the stable code, not the env names",
      captured.body?.code,
      "MEDIA_NOT_CONFIGURED",
    )
    assert(
      "the 503 body never names an env variable",
      !JSON.stringify(captured.body).includes("R2_PRIVATE_ENDPOINT"),
    )
  }

  {
    const { res, captured } = capture()
    sendCommissionError(res as never, {
      type: "conflict",
      message: "STALE_STATE",
      code: "STALE_STATE",
    })
    assertEqual("a coded conflict is still 409", captured.status, 409)
    assertEqual("the conflict keeps its code", captured.body?.code, "STALE_STATE")
  }
  assertEqual(
    "the path normaliser keeps a bare root",
    normalisePath("///"),
    "/",
  )

  // -------------------------------------------------------------------------
  // Static: the real store (Redis when configured)
  // -------------------------------------------------------------------------

  console.log("\nstatic: store token bucket")
  // One token per second: slow enough that the round-trip latency between two
  // calls cannot refill a token, which is what makes the burst observable.
  const storeRule = { allowance: 1, windowMs: 1000, capacity: 2 }
  const storeKey = `forma:verify:rh:${Date.now()}`
  const first = await takeTokens([{ key: storeKey, ...storeRule }])
  const second = await takeTokens([{ key: storeKey, ...storeRule }])
  const third = await takeTokens([{ key: storeKey, ...storeRule }])
  assert("the store allows up to the burst", first.allowed && second.allowed)
  assert("the store refuses past the burst", !third.allowed, "third request was allowed")
  assert("the store reports a retry delay", third.retryAfterMs > 0, String(third.retryAfterMs))

  await new Promise((resolve) => setTimeout(resolve, 1100))
  const refilled = await takeTokens([{ key: storeKey, ...storeRule }])
  assert("the store refills over time", refilled.allowed, "no token after the refill interval")

  // A completion belongs to the claim that made it: a handler that outlives the
  // pending TTL must not overwrite or delete a record another request completed.
  const nonceCustomer = `cus_verify_nonce_${Date.now()}`
  const nonceKey = "verify-nonce-key-000000000000"
  const claim = await claimIdempotency({ customerId: nonceCustomer, key: nonceKey, fingerprint: "fp-1" })
  assert("a fresh claim returns a nonce", claim.outcome === "fresh")

  if (claim.outcome === "fresh") {
    const foreign = "0".repeat(24)
    const refusedComplete = await completeIdempotency({
      customerId: nonceCustomer,
      key: nonceKey,
      fingerprint: "fp-1",
      nonce: foreign,
      status: 201,
      body: { stolen: true },
    })
    assert("a completion with a foreign nonce is refused", refusedComplete === false)

    const stillPending = await claimIdempotency({ customerId: nonceCustomer, key: nonceKey, fingerprint: "fp-1" })
    assert("the record is still pending after the refused completion", stillPending.outcome === "inflight")

    const owned = await completeIdempotency({
      customerId: nonceCustomer,
      key: nonceKey,
      fingerprint: "fp-1",
      nonce: claim.nonce,
      status: 201,
      body: { ok: true },
    })
    assert("a completion with its own nonce is written", owned === true)

    const replayed = await claimIdempotency({ customerId: nonceCustomer, key: nonceKey, fingerprint: "fp-1" })
    assert(
      "the completed record replays",
      replayed.outcome === "replay" && replayed.status === 201,
    )

    const foreignExtend = await extendIdempotency({
      customerId: nonceCustomer,
      key: nonceKey,
      nonce: foreign,
    })
    assert("an extend with a foreign nonce is refused", foreignExtend === false)

    const ownedExtend = await extendIdempotency({
      customerId: nonceCustomer,
      key: nonceKey,
      nonce: claim.nonce,
    })
    assert("an extend with its own nonce succeeds", ownedExtend === true)

    const lateRelease = await releaseIdempotency({
      customerId: nonceCustomer,
      key: nonceKey,
      nonce: foreign,
    })
    assert("a stale release cannot delete the successful record", lateRelease === false)

    const afterLate = await claimIdempotency({ customerId: nonceCustomer, key: nonceKey, fingerprint: "fp-1" })
    assert("the record still replays after the stale release", afterLate.outcome === "replay")
  }

  const sharedKey = `forma:verify:rh:ip:${Date.now()}`
  await takeTokens([{ key: sharedKey, ...storeRule }])
  await takeTokens([{ key: sharedKey, ...storeRule }])
  const sharedRefused = await takeTokens([{ key: sharedKey, ...storeRule }])
  assert("a shared key refuses the third caller", !sharedRefused.allowed)

  // -------------------------------------------------------------------------
  // Static: the quote family's hardening (§9.7 item 2562)
  // -------------------------------------------------------------------------

  console.log("\nstatic: quote rate-limit buckets and body caps")
  assertEqual(
    "quote create is its own budget",
    quoteRateBucketFor("POST", "/store/custom/quotes"),
    "quotes:create",
  )
  assertEqual(
    "quote upload-intents is its own budget",
    quoteRateBucketFor("POST", "/store/custom/quotes/quo_1/assets/upload-intents"),
    "quotes:upload-intent",
  )
  assertEqual(
    "quote finalize is its own budget",
    quoteRateBucketFor("POST", "/store/custom/quotes/quo_1/assets/qasset_1/finalize"),
    "quotes:finalize",
  )
  assertEqual(
    "quote accept is its own budget",
    quoteRateBucketFor("POST", "/store/custom/quotes/quo_1/accept"),
    "quotes:accept",
  )
  assertEqual(
    "quote checkout is its own budget",
    quoteRateBucketFor("POST", "/store/custom/quotes/quo_1/checkout"),
    "quotes:checkout",
  )
  assertEqual(
    "quote completion is its own budget",
    quoteRateBucketFor("POST", "/store/custom/quotes/quo_1/complete"),
    "quotes:complete",
  )
  assertEqual(
    "the quote detail read is not metered by the mutation table",
    quoteRateBucketFor("GET", "/store/custom/quotes/quo_1"),
    null,
  )
  assertEqual(
    "an unknown child of the quote family has no borrowed budget",
    quoteRateBucketFor("POST", "/store/custom/quotes/quo_1/something-new"),
    null,
  )
  assertEqual(
    "a lookalike quote prefix is not the family",
    quoteRateBucketFor("POST", "/store/custom/quotesXYZ"),
    null,
  )
  assertEqual(
    "a quote bucket never collides with a commission bucket",
    quoteRateBucketFor("POST", "/store/custom/commissions"),
    null,
  )
  assertEqual(
    "a quote create may be replayed",
    idempotencyAppliesTo("POST", "/store/custom/quotes"),
    true,
  )
  assertEqual(
    "a quote acceptance may be replayed",
    idempotencyAppliesTo("POST", "/store/custom/quotes/quo_1/accept"),
    true,
  )
  assertEqual(
    "a quote upload intent is not stored (its response is a presigned PUT)",
    idempotencyAppliesTo("POST", "/store/custom/quotes/quo_1/assets/upload-intents"),
    false,
  )
  assertEqual(
    "a quote checkout is not stored (its response will carry a client secret)",
    idempotencyAppliesTo("POST", "/store/custom/quotes/quo_1/checkout"),
    false,
  )
  assertEqual("the quote create body cap is 16kb", QUOTE_BODY_LIMITS.create, "16kb")

  const QUOTE_BODY_CAP_SAMPLES = [
    "/store/custom/quotes",
    "/store/custom/quotes/quo_1/assets/upload-intents",
    "/store/custom/quotes/quo_1/assets/qasset_1/finalize",
    "/store/custom/quotes/quo_1/accept",
    "/store/custom/quotes/quo_1/checkout",
    "/store/custom/quotes/quo_1/complete",
  ]
  assertEqual("one body cap per quote mutation", QUOTE_BODY_PARSER_ROUTES.length, QUOTE_BODY_CAP_SAMPLES.length)
  QUOTE_BODY_PARSER_ROUTES.forEach((route, index) => {
    const sample = QUOTE_BODY_CAP_SAMPLES[index]!
    assert(`quote body cap ${index} matches the bare form`, route.matcher.test(sample), sample)
    assert(`quote body cap ${index} matches a trailing slash`, route.matcher.test(`${sample}/`), `${sample}/`)
    assert(
      `quote body cap ${index} matches an upper-case form`,
      route.matcher.test(sample.toUpperCase()),
      sample.toUpperCase(),
    )
  })

  assert(
    "the quote matcher covers the collection and every child",
    QUOTE_STORE_ROUTE_MATCHER.test("/store/custom/quotes") &&
      QUOTE_STORE_ROUTE_MATCHER.test("/store/custom/quotes/quo_1/accept"),
  )
  assert(
    "the quote matcher refuses a lookalike prefix",
    !QUOTE_STORE_ROUTE_MATCHER.test("/store/custom/quotesXYZ"),
  )
  assertEqual("one internal quote body cap", QUOTE_FAILURE_BODY_PARSER_ROUTES.length, 1)
  assert(
    "the analysis-failure cap matches bare, trailing-slash and upper-case forms",
    QUOTE_FAILURE_BODY_PARSER_ROUTES[0]!.matcher.test("/internal/custom/quotes/analysis-failures") &&
      QUOTE_FAILURE_BODY_PARSER_ROUTES[0]!.matcher.test("/internal/custom/quotes/analysis-failures//") &&
      QUOTE_FAILURE_BODY_PARSER_ROUTES[0]!.matcher.test("/INTERNAL/CUSTOM/QUOTES/ANALYSIS-FAILURES"),
  )

  // -------------------------------------------------------------------------
  // HTTP matrix
  // -------------------------------------------------------------------------

  const baseUrl = (process.env.MEDUSA_VERIFY_URL ?? "http://localhost:9000").replace(/\/$/, "")
  const jwtSecret = process.env.JWT_SECRET
  const storeCors = (process.env.STORE_CORS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean)
  const allowedOrigin = storeCors[0]

  console.log(`\nhttp: ${baseUrl}`)

  const service = container.resolve(COMMISSIONS_MODULE) as any
  const knex = container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as any

  const purgeFixtures = async () => {
    const rows: { id: string }[] = await knex("commission")
      .select("id")
      .whereLike("owner_customer_id", `${OWNER_PREFIX}%`)
    const ids = rows.map((row) => row.id)
    if (ids.length === 0) return
    const chargeIds: string[] = (
      await knex("commission_charge").select("id").whereIn("commission_id", ids)
    ).map((row: { id: string }) => row.id)
    if (chargeIds.length > 0) {
      await knex("commissions_commission_charge_payment_payment_collection")
        .whereIn("commission_charge_id", chargeIds)
        .del()
    }
    await knex("commissions_commission_cart_cart").whereIn("commission_id", ids).del()
    await knex("commissions_commission_order_order").whereIn("commission_id", ids).del()
    await knex("customer_customer_commissions_commission").whereIn("commission_id", ids).del()
    await knex("commission_event").whereIn("commission_id", ids).del()
    await knex("commission_asset").whereIn("commission_id", ids).del()
    await knex("commission_charge").whereIn("commission_id", ids).del()
    await knex("commission").whereIn("id", ids).del()
  }

  await purgeFixtures()

  /**
   * The `/store` prefix requires a publishable key before any handler runs, so
   * the matrix must carry the real one. It is selected through the storefront
   * sales channel rather than `limit 1`: a key bound to another channel still
   * authenticates, but it would not be the key FORMA's storefront uses.
   */
  const publishableRows: { token: string }[] = await knex("api_key as ak")
    .join("publishable_api_key_sales_channel as pk", "pk.publishable_key_id", "ak.id")
    .join("sales_channel as sc", "sc.id", "pk.sales_channel_id")
    .where("ak.type", "publishable")
    .whereNull("ak.revoked_at")
    .where("sc.name", "FORMA Storefront")
    .select("ak.token")
    .limit(1)

  const publishableKey =
    publishableRows[0]?.token ??
    (
      (await knex("api_key")
        .where("type", "publishable")
        .whereNull("revoked_at")
        .select("token")
        .limit(1)) as { token: string }[]
    )[0]?.token

  if (!publishableKey) {
    throw new Error("no publishable API key found; run the seed first")
  }

  const run = Date.now().toString(36)
  /**
   * Per-run client addresses. The address budget is real and shared, so a
   * fixed fixture address would make the second run inside the hour answer
   * 429 for reasons the assertions do not describe. TEST-NET-3 is never
   * routed, so these are safe to invent.
   */
  const ipBase = 1 + Math.floor(Math.random() * 200)
  const ipFor = (offset: number) => `198.51.100.${((ipBase + offset - 1) % 250) + 1}`
  const ipAnon = ipFor(0)
  const ipBurst = ipFor(1)
  const ipOversize = ipFor(2)
  const ipSession = ipFor(3)
  const ipOrigin = ipFor(4)
  const ipMissing = ipFor(5)
  const ipMalformed = ipFor(6)
  const owner = (suffix: string) => `${OWNER_PREFIX}_${run}_${suffix}`

  /** A customer JWT the API's own verifier accepts: same shape the auth module issues. */
  const mintToken = (actorId: string): string => {
    if (!jwtSecret) throw new Error("JWT_SECRET is not set; run this through `medusa exec`")
    const encode = (value: unknown) =>
      Buffer.from(JSON.stringify(value)).toString("base64url")
    const header = encode({ alg: "HS256", typ: "JWT" })
    const now = Math.floor(Date.now() / 1000)
    const payload = encode({
      actor_id: actorId,
      actor_type: "customer",
      auth_identity_id: `authid_${actorId}`,
      app_metadata: {},
      user_metadata: {},
      iat: now,
      exp: now + 3600,
    })
    const signature = createHmac("sha256", jwtSecret).update(`${header}.${payload}`).digest("base64url")
    return `${header}.${payload}.${signature}`
  }

  const call = async (input: {
    method: string
    path: string
    token?: string
    cookie?: string
    ip: string
    origin?: string | null
    idempotencyKey?: string
    body?: unknown
    rawBody?: string
  }): Promise<HttpResult> => {
    const headers: Record<string, string> = {
      "x-forwarded-for": input.ip,
      "content-type": "application/json",
      "x-publishable-api-key": publishableKey,
    }
    if (input.token) headers.authorization = `Bearer ${input.token}`
    if (input.cookie) headers.cookie = input.cookie
    if (input.origin !== undefined && input.origin !== null) headers.origin = input.origin
    if (input.idempotencyKey) headers["idempotency-key"] = input.idempotencyKey

    const response = await fetch(`${baseUrl}${input.path}`, {
      method: input.method,
      headers,
      body: input.rawBody ?? (input.body === undefined ? undefined : JSON.stringify(input.body)),
    })

    const text = await response.text()
    let body: Json | null = null
    try {
      const parsed: unknown = JSON.parse(text)
      body = typeof parsed === "object" && parsed !== null ? (parsed as Json) : null
    } catch {
      body = null
    }

    return { status: response.status, headers: response.headers, body, text }
  }

  const codeOf = (result: HttpResult): unknown =>
    result.body && typeof result.body.code === "string" ? result.body.code : undefined

  try {
    const customerA = owner("a")
    const customerB = owner("b")
    const customerC = owner("c")
    const customerD = owner("d")
    const customerE = owner("e")
    const customerF = owner("f")
    const customerG = owner("g")
    const customerH = owner("h")
    const ipTrailing = ipFor(7)

    // 1. Authentication still comes first.
    const anonymous = await call({ method: "POST", path: "/store/custom/commissions", ip: ipAnon, body: CREATE_BODY })
    assertEqual("unauthenticated create is 401", anonymous.status, 401)

    const anonymousNested = await call({ method: "GET", path: "/store/custom/commissions/com_missing", ip: ipAnon })
    assertEqual("unauthenticated nested route is 401", anonymousNested.status, 401)

    // 2. Origin rules for a bearer caller.
    const foreign = await call({
      method: "POST",
      path: "/store/custom/commissions",
      token: mintToken(customerB),
      ip: ipBurst,
      origin: "https://evil.example",
      body: CREATE_BODY,
    })
    assertEqual("foreign Origin is refused", foreign.status, 403)
    assertEqual("foreign Origin answers ORIGIN_NOT_ALLOWED", codeOf(foreign), "ORIGIN_NOT_ALLOWED")

    const opaque = await call({
      method: "POST",
      path: "/store/custom/commissions",
      token: mintToken(customerB),
      ip: ipBurst,
      origin: "null",
      body: CREATE_BODY,
    })
    assertEqual("the null Origin is refused", opaque.status, 403)

    // 3. Server-to-server create, then idempotent replay.
    const key = `rh${run}${"a".repeat(20)}`
    const created = await call({
      method: "POST",
      path: "/store/custom/commissions",
      token: mintToken(customerB),
      ip: ipBurst,
      idempotencyKey: key,
      body: CREATE_BODY,
    })
    assertEqual("a bearer create with no Origin is allowed", created.status, 201)

    const createdId =
      created.body && typeof created.body.commission === "object" && created.body.commission !== null
        ? (created.body.commission as Json).id
        : undefined
    assert("the create returns a commission id", typeof createdId === "string")

    const replayed = await call({
      method: "POST",
      path: "/store/custom/commissions",
      token: mintToken(customerB),
      ip: ipBurst,
      idempotencyKey: key,
      body: CREATE_BODY,
    })
    assertEqual("a replay answers the stored status", replayed.status, 201)
    assertEqual("a replay is marked replayed", replayed.headers.get("idempotent-replayed"), "true")
    const replayedId =
      replayed.body && typeof replayed.body.commission === "object" && replayed.body.commission !== null
        ? (replayed.body.commission as Json).id
        : undefined
    assertEqual("a replay returns the same commission", replayedId, createdId)

    const reused = await call({
      method: "POST",
      path: "/store/custom/commissions",
      token: mintToken(customerB),
      ip: ipBurst,
      idempotencyKey: key,
      body: { ...CREATE_BODY, gift_note: "a different body" },
    })
    assertEqual("a reused key with a different body is 409", reused.status, 409)
    assertEqual("a reused key answers IDEMPOTENCY_KEY_REUSED", codeOf(reused), "IDEMPOTENCY_KEY_REUSED")

    // Its own actor and address: the rate limiter runs before the key check, so
    // borrowing customer B's budget here would answer 429 instead of 400.
    const malformedKey = await call({
      method: "POST",
      path: "/store/custom/commissions",
      token: mintToken(customerG),
      ip: ipMalformed,
      idempotencyKey: "short",
      body: CREATE_BODY,
    })
    assertEqual("a malformed key is 400", malformedKey.status, 400)
    assertEqual(
      "a malformed key answers IDEMPOTENCY_KEY_INVALID",
      codeOf(malformedKey),
      "IDEMPOTENCY_KEY_INVALID",
    )

    // 3b. The customer list: own rows only, no child collections, strict query.
    const listAnonymous = await call({
      method: "GET",
      path: "/store/custom/commissions",
      ip: ipAnon,
    })
    assertEqual("unauthenticated list is 401", listAnonymous.status, 401)

    const listB = await call({
      method: "GET",
      path: "/store/custom/commissions",
      token: mintToken(customerB),
      ip: ipBurst,
    })
    assertEqual("the owner lists their commissions", listB.status, 200)
    const listBRows = Array.isArray(listB.body?.commissions)
      ? (listB.body?.commissions as Json[])
      : []
    assert(
      "the list contains the commission just created",
      listBRows.some((row) => row.id === createdId),
    )
    assert(
      "list rows carry no assets, events or charges",
      listBRows.length > 0 &&
        listBRows.every(
          (row) => !("assets" in row) && !("events" in row) && !("charges" in row),
        ),
    )

    const listA = await call({
      method: "GET",
      path: "/store/custom/commissions",
      token: mintToken(customerA),
      ip: ipTrailing,
    })
    assertEqual("another customer lists their own history", listA.status, 200)
    const listARows = Array.isArray(listA.body?.commissions)
      ? (listA.body?.commissions as Json[])
      : []
    assert(
      "another customer never sees this commission",
      !listARows.some((row) => row.id === createdId),
    )

    const listBadQuery = await call({
      method: "GET",
      path: "/store/custom/commissions?status=brief_received",
      token: mintToken(customerB),
      ip: ipBurst,
    })
    assertEqual("an unknown list filter is refused", listBadQuery.status, 400)

    // 4. Burst: customer B has now spent its three tokens (create, replay, reused).
    const overCustomer = await call({
      method: "POST",
      path: "/store/custom/commissions",
      token: mintToken(customerB),
      ip: ipBurst,
      body: CREATE_BODY,
    })
    assertEqual("one request past the customer burst is 429", overCustomer.status, 429)
    assertEqual("the rate limit answers RATE_LIMITED", codeOf(overCustomer), "RATE_LIMITED")
    const retryAfter = Number(overCustomer.headers.get("retry-after"))
    assert("the rate limit sends Retry-After", Number.isFinite(retryAfter) && retryAfter > 0, String(retryAfter))

    // 5. The address budget is shared between customers.
    const overAddress = await call({
      method: "POST",
      path: "/store/custom/commissions",
      token: mintToken(customerC),
      ip: ipBurst,
      body: CREATE_BODY,
    })
    assertEqual("a second customer on the exhausted address is 429", overAddress.status, 429)

    // 6. Request-size cap, before any handler work.
    const oversize = await call({
      method: "POST",
      path: "/store/custom/commissions",
      token: mintToken(customerD),
      ip: ipOversize,
      rawBody: JSON.stringify({ ...CREATE_BODY, gift_note: "x".repeat(20_000) }),
    })
    assertEqual("an oversized body is 413", oversize.status, 413)

    // 6b. The same cap must survive a trailing slash (Express treats it as the
    // same route, so a `$`-anchored matcher would silently use the 100 KB default).
    const oversizeTrailing = await call({
      method: "POST",
      path: "/store/custom/commissions/",
      token: mintToken(customerH),
      ip: ipTrailing,
      rawBody: JSON.stringify({ ...CREATE_BODY, gift_note: "x".repeat(20_000) }),
    })
    assertEqual("a trailing slash does not escape the body cap", oversizeTrailing.status, 413)

    // 6c. Express serves the route case-insensitively, so the guards must too.
    const oversizeUpper = await call({
      method: "POST",
      path: "/STORE/CUSTOM/COMMISSIONS",
      token: mintToken(customerH),
      ip: ipTrailing,
      rawBody: JSON.stringify({ ...CREATE_BODY, gift_note: "x".repeat(20_000) }),
    })
    assertEqual("an upper-case path does not escape the body cap", oversizeUpper.status, 413)

    const anonymousUpper = await call({
      method: "GET",
      path: "/STORE/CUSTOM/COMMISSIONS/com_missing",
      ip: ipAnon,
    })
    assertEqual("an upper-case nested route still requires authentication", anonymousUpper.status, 401)

    // 7. Session-cookie caller: CSRF is real there.
    const sessionToken = mintToken(customerE)
    const login = await fetch(`${baseUrl}/auth/session`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${sessionToken}`,
        "x-forwarded-for": ipSession,
        "content-type": "application/json",
      },
    })
    const setCookie = login.headers.get("set-cookie") ?? ""
    const cookie = setCookie.split(";")[0] ?? ""
    assertEqual("the session exchange succeeds", login.status, 200)
    assert("the session exchange sets a cookie", cookie.startsWith("connect.sid="), cookie)

    const cookieNoOrigin = await call({
      method: "POST",
      path: "/store/custom/commissions",
      cookie,
      ip: ipSession,
      body: CREATE_BODY,
    })
    assertEqual("a cookied mutation without Origin is 403", cookieNoOrigin.status, 403)
    assertEqual("a cookied mutation without Origin answers ORIGIN_REQUIRED", codeOf(cookieNoOrigin), "ORIGIN_REQUIRED")

    const cookieForeign = await call({
      method: "POST",
      path: "/store/custom/commissions",
      cookie,
      ip: ipSession,
      origin: "https://evil.example",
      body: CREATE_BODY,
    })
    assertEqual("a cookied mutation from a foreign Origin is 403", cookieForeign.status, 403)

    const cookieAllowed = await call({
      method: "POST",
      path: "/store/custom/commissions",
      cookie,
      ip: ipSession,
      origin: allowedOrigin,
      body: CREATE_BODY,
    })
    assertEqual(`a cookied mutation from ${allowedOrigin} is allowed`, cookieAllowed.status, 201)

    await fetch(`${baseUrl}/auth/session`, {
      method: "DELETE",
      headers: { cookie, "x-forwarded-for": ipSession },
    })

    // 8. A bearer caller may present an allowlisted Origin too.
    const originAllowed = await call({
      method: "POST",
      path: "/store/custom/commissions",
      token: mintToken(customerF),
      ip: ipOrigin,
      origin: allowedOrigin,
      body: CREATE_BODY,
    })
    assertEqual("an allowlisted Origin with a bearer token is allowed", originAllowed.status, 201)

    // 9. Ownership is still server-derived: every row belongs to the minted actor.
    const owners: { owner_customer_id: string }[] = await knex("commission")
      .select("owner_customer_id")
      .whereLike("owner_customer_id", `${OWNER_PREFIX}%`)
    assert(
      "every created commission is owned by the bearer's actor id",
      owners.length > 0 && owners.every((row) => row.owner_customer_id.startsWith(`${OWNER_PREFIX}_${run}`)),
      JSON.stringify(owners.map((row) => row.owner_customer_id)),
    )

    // 10. An oversized read is not metered, and a missing commission still 404s.
    const missing = await call({
      method: "GET",
      path: "/store/custom/commissions/com_does_not_exist",
      token: mintToken(customerF),
      ip: ipMissing,
    })
    assertEqual("a missing commission is 404", missing.status, 404)
    assertEqual("a missing commission answers COMMISSION_NOT_FOUND", codeOf(missing), "COMMISSION_NOT_FOUND")

    // 11. The service still holds the rows the HTTP layer created.
    const listed = await service.listCommissions({ owner_customer_id: customerB })
    assert("the module sees the created commission", Array.isArray(listed) && listed.length >= 1)
  } catch (error) {
    fail("http matrix", (error as Error).message)
  } finally {
    await purgeFixtures()
  }

  console.log(`\n${passes} passed, ${failures.length} failed`)
  if (failures.length > 0) {
    throw new Error(`verify:route-hardening found ${failures.length} problem(s)`)
  }
  console.log("verify:route-hardening OK")
}