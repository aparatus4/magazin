import { createHmac, randomBytes, randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { join } from "node:path"

import { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import { QuoteCapabilitiesSchema } from "@forma/contracts/quote"

import {
  QUOTE_BODY_PARSER_ROUTES,
  QUOTE_FAILURE_BODY_PARSER_ROUTES,
  QUOTE_STORE_ROUTE_MATCHER,
} from "../api/middlewares"
import { quoteRateBucketFor } from "../lib/security/policy"
import { readPrivateMediaConfig } from "../lib/media"
import {
  resolveFailureKeyring,
  signFailureRequest,
} from "../lib/quotes/failure-auth"

/* eslint-disable no-console */

/**
 * `pnpm --dir apps/medusa verify:quote-routes`
 *
 * The Store API contract for the quote flow (§9.7 item 2562) over real HTTP
 * against a running `medusa develop` (default `http://localhost:9000`, override
 * with `MEDUSA_VERIFY_URL`).
 *
 * What it proves is the route family's behaviour, not the pipeline: the
 * workflow layer is `verify:quotes`' job. So the matrix is auth (401 on the
 * collection and on every nested route), the exact-Origin rule for a bearer and
 * for a cookie session, strict bodies that refuse browser-owned fields by name,
 * the owner gate with one byte-identical 404 for a foreign and a missing id, the
 * coded 409s that survive Medusa's error handler, the per-customer budget, the
 * 413 from the body parser, and the analysis-failure sink's signature, clock,
 * nonce, vocabulary and 404.
 *
 * Two honest boundaries, printed rather than hidden:
 *
 * - **Creating a quote needs the studio's option document.** With
 *   `QUOTE_CAPABILITIES_JSON` on both this process and the server the create
 *   block runs; without it those checks are SKIPPED with the reason, because the
 *   plan deliberately seeds no option keys (D-46, item 2573 owns the first
 *   document).
 * - **The upload hop needs private storage.** With `R2_PRIVATE_*` configured the
 *   intent must answer 201; with placeholders it must answer the coded 503.
 *   Either way the family's ownership and validation refusals are asserted.
 *
 * Fixtures use the `cus_qverify` owner prefix and are purged at the start and
 * the end. Customer JWTs are minted with the API's own `JWT_SECRET`, so no auth
 * fixture is created by the reads.
 */

const OWNER_PREFIX = "cus_qverify"

type Json = Record<string, unknown>

interface HttpResult {
  status: number
  headers: Headers
  body: Json | null
  text: string
}

type CreateBody = {
  process_key: string
  material_key: string
  finish_key: string
  quantity: number
  customer_notes?: string
}

export default async function verifyQuoteRoutes({ container }: ExecArgs) {
  const failures: string[] = []
  let passes = 0
  let skipped = 0

  const pass = (name: string) => {
    passes += 1
    console.log(`  ok   ${name}`)
  }
  const fail = (name: string, detail: string) => {
    failures.push(`${name}: ${detail}`)
    console.log(`  FAIL ${name} — ${detail}`)
  }
  const skip = (name: string, reason: string) => {
    skipped += 1
    console.log(`  SKIP ${name} — ${reason}`)
  }
  const assert = (name: string, condition: boolean, detail = "") => {
    if (condition) pass(name)
    else fail(name, detail || "assertion failed")
  }
  const assertEqual = <T>(name: string, actual: T, expected: T) => {
    assert(name, Object.is(actual, expected), `expected ${String(expected)}, got ${String(actual)}`)
  }

  // -------------------------------------------------------------------------
  // Static: matchers, buckets, files
  // -------------------------------------------------------------------------

  console.log("\nstatic: matchers, buckets and route files")

  assert(
    "the quote matcher covers the collection and every child",
    QUOTE_STORE_ROUTE_MATCHER.test("/store/custom/quotes") &&
      QUOTE_STORE_ROUTE_MATCHER.test("/store/custom/quotes/quo_1/assets/upload-intents") &&
      QUOTE_STORE_ROUTE_MATCHER.test("/STORE/CUSTOM/QUOTES/QUO_1/ACCEPT"),
  )
  assert(
    "the quote matcher refuses a lookalike prefix",
    !QUOTE_STORE_ROUTE_MATCHER.test("/store/custom/quotesXYZ"),
  )
  assertEqual(
    "create is its own budget",
    quoteRateBucketFor("POST", "/store/custom/quotes"),
    "quotes:create",
  )
  assertEqual(
    "accept is its own budget",
    quoteRateBucketFor("POST", "/store/custom/quotes/quo_1/accept"),
    "quotes:accept",
  )
  assertEqual(
    "checkout is its own budget",
    quoteRateBucketFor("POST", "/store/custom/quotes/quo_1/checkout"),
    "quotes:checkout",
  )
  assertEqual(
    "the completion route is its own budget",
    quoteRateBucketFor("POST", "/store/custom/quotes/quo_1/complete"),
    "quotes:complete",
  )
  assertEqual("a read is unmetered", quoteRateBucketFor("GET", "/store/custom/quotes/quo_1"), null)
  assertEqual("one body cap per quote mutation", QUOTE_BODY_PARSER_ROUTES.length, 6)
  assertEqual("one internal report body cap", QUOTE_FAILURE_BODY_PARSER_ROUTES.length, 1)

  const routeFiles = [
    "api/store/custom/quotes/route.ts",
    "api/store/custom/quotes/validators.ts",
    "api/store/custom/quotes/[id]/route.ts",
    "api/store/custom/quotes/[id]/assets/upload-intents/route.ts",
    "api/store/custom/quotes/[id]/assets/[asset_id]/finalize/route.ts",
    "api/store/custom/quotes/[id]/analysis/route.ts",
    "api/store/custom/quotes/[id]/accept/route.ts",
    "api/store/custom/quotes/[id]/checkout/route.ts",
    "api/store/custom/quotes/[id]/complete/route.ts",
    "api/internal/custom/quotes/analysis-failures/route.ts",
  ]
  const missingFiles = routeFiles.filter((file) => !existsSync(join(process.cwd(), "src", file)))
  assert(
    `all ${routeFiles.length} quote route files exist`,
    missingFiles.length === 0,
    missingFiles.join(", "),
  )

  // -------------------------------------------------------------------------
  // Fixture configuration
  // -------------------------------------------------------------------------

  const capabilitiesRaw = process.env.QUOTE_CAPABILITIES_JSON?.trim()
  let createBody: CreateBody | null = null
  if (capabilitiesRaw) {
    try {
      const parsed = QuoteCapabilitiesSchema.safeParse(JSON.parse(capabilitiesRaw))
      if (parsed.success) {
        const process = parsed.data.processes[0]!
        const material = process.materials[0]!
        const finish = material.finishes[0]!
        createBody = {
          process_key: process.key,
          material_key: material.key,
          finish_key: finish.key,
          quantity: 1,
          customer_notes: "route verification",
        }
      } else {
        fail("the capability document parses", parsed.error.issues[0]?.message ?? "invalid")
      }
    } catch (error) {
      fail("the capability document parses", (error as Error).message)
    }
  }
  const turnstileConfigured = Boolean(process.env.TURNSTILE_SECRET_KEY?.trim())
  const canCreate = createBody !== null && !turnstileConfigured

  let storageConfigured = true
  try {
    readPrivateMediaConfig()
  } catch {
    storageConfigured = false
  }

  let failureKeyring
  try {
    failureKeyring = resolveFailureKeyring()
  } catch (error) {
    throw new Error(
      `QUOTE_ANALYSIS_FAILURE_KEYS is not usable in this process (${(error as Error).message}); ` +
        "the internal sink cannot be exercised",
    )
  }
  const [failureKeyId, failureSecret] = [...failureKeyring.entries()][0]!

  // -------------------------------------------------------------------------
  // HTTP setup
  // -------------------------------------------------------------------------

  const baseUrl = (process.env.MEDUSA_VERIFY_URL ?? "http://localhost:9000").replace(/\/$/, "")
  const jwtSecret = process.env.JWT_SECRET
  const storeCors = (process.env.STORE_CORS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean)
  const allowedOrigin = storeCors[0]

  console.log(`\nhttp: ${baseUrl}`)

  const knex = container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as any

  const run = Date.now().toString(36)
  const owner = (suffix: string) => `${OWNER_PREFIX}_${run}_${suffix}`
  const ipBase = 1 + Math.floor(Math.random() * 150)
  const ipFor = (offset: number) => `198.51.100.${((ipBase + offset - 1) % 250) + 1}`

  const mintToken = (actorId: string): string => {
    if (!jwtSecret) throw new Error("JWT_SECRET is not set; run this through `medusa exec`")
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")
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

  const purgeFixtures = async () => {
    const rows: { id: string }[] = await knex("quote")
      .select("id")
      .whereLike("owner_customer_id", `${OWNER_PREFIX}%`)
    const ids = rows.map((row) => row.id)
    if (ids.length === 0) return
    await knex("customer_customer_quotes_quote").whereIn("quote_id", ids).del()
    await knex("quotes_quote_cart_cart").whereIn("quote_id", ids).del()
    await knex("quotes_quote_order_order").whereIn("quote_id", ids).del()
    await knex("quote_event").whereIn("quote_id", ids).del()
    await knex("quote_analysis").whereIn("quote_id", ids).del()
    await knex("quote_asset").whereIn("quote_id", ids).del()
    await knex("quote").whereIn("id", ids).del()
  }

  await purgeFixtures()

  /**
   * The `/store` prefix requires a publishable key before any handler runs. It is
   * selected through the storefront sales channel rather than `limit 1`: a key
   * bound to another channel still authenticates but is not the one FORMA's
   * storefront uses.
   */
  const publishableRows: { token: string }[] = await knex("api_key as ak")
    .join("publishable_api_key_sales_channel as pk", "pk.publishable_key_id", "ak.id")
    .join("sales_channel as sc", "sc.id", "pk.sales_channel_id")
    .where("ak.type", "publishable")
    .whereNull("ak.revoked_at")
    .where("sc.name", "FORMA Storefront")
    .select("ak.token")
    .limit(1)
  const publishableKey = publishableRows[0]?.token
  if (!publishableKey) throw new Error("no publishable API key found; run the seed first")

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
    headers?: Record<string, string>
  }): Promise<HttpResult> => {
    const headers: Record<string, string> = {
      "x-forwarded-for": input.ip,
      "content-type": "application/json",
      // Medusa's publishable-key middleware runs on `/store` regardless of case,
      // so the header must be attached regardless of case too.
      ...(input.path.toLowerCase().startsWith("/store/") ? { "x-publishable-api-key": publishableKey } : {}),
      ...(input.headers ?? {}),
    }
    if (input.token) headers.authorization = `Bearer ${input.token}`
    if (input.cookie) headers.cookie = input.cookie
    if (input.origin !== undefined && input.origin !== null) headers.origin = input.origin
    if (input.idempotencyKey) headers["idempotency-key"] = input.idempotencyKey

    const method = input.method.toUpperCase()
    const response = await fetch(`${baseUrl}${input.path}`, {
      method,
      headers,
      body:
        method === "GET" || method === "HEAD"
          ? undefined
          : input.rawBody ?? (input.body === undefined ? undefined : JSON.stringify(input.body)),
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

  const quoteIdOf = (result: HttpResult): string | undefined => {
    const quote = result.body?.quote
    if (typeof quote !== "object" || quote === null) return undefined
    const id = (quote as Json).id
    return typeof id === "string" ? id : undefined
  }

  const sign = (body: unknown, overrides: { now?: Date; nonce?: string; keyId?: string; secret?: string } = {}) =>
    signFailureRequest({
      keyId: overrides.keyId ?? failureKeyId,
      secret: overrides.secret ?? failureSecret,
      body: JSON.stringify(body),
      now: overrides.now,
      nonce: overrides.nonce,
    })

  try {
    const customerA = owner("a")
    const customerB = owner("b")
    const customerC = owner("c")
    const customerD = owner("d")
    const customerE = owner("e")
    const customerF = owner("f")
    const customerG = owner("g")
    const customerH = owner("h")

    /*
     * §8.7.3 I is keyed by customer *and* address, and the burst is a property
     * of each key. A shared fixture address would exhaust its own budget halfway
     * down the matrix and turn every later assertion into 429, so every block
     * that mutates gets its own address as well as its own customer.
     */
    const ipAnon = ipFor(0)
    const ipOrigin = ipFor(1)
    const ipSession = ipFor(2)
    const ipStrictA = ipFor(3)
    const ipStrictB = ipFor(4)
    const ipOversize = ipFor(5)
    const ipOwnerA = ipFor(6)
    const ipMalformed = ipFor(7)
    const ipBurst = ipFor(8)
    const ipIntentA = ipFor(9)
    const ipIntentF = ipFor(10)
    const ipFinalize = ipFor(11)
    const ipAcceptA = ipFor(12)
    const ipAcceptF = ipFor(13)
    const ipCheckoutA = ipFor(14)
    const ipCheckoutF = ipFor(15)
    const ipCompleteA = ipFor(16)
    const ipCompleteF = ipFor(17)

    // 1. Authentication comes first on every route in the family.
    const anonymousChecks: Array<{ name: string; method: string; path: string }> = [
      { name: "the collection", method: "POST", path: "/store/custom/quotes" },
      { name: "the list read", method: "GET", path: "/store/custom/quotes" },
      { name: "the detail read", method: "GET", path: "/store/custom/quotes/quo_missing" },
      { name: "the analysis read", method: "GET", path: "/store/custom/quotes/quo_missing/analysis" },
      { name: "the upload intent", method: "POST", path: "/store/custom/quotes/quo_missing/assets/upload-intents" },
      {
        name: "finalize",
        method: "POST",
        path: "/store/custom/quotes/quo_missing/assets/qasset_missing/finalize",
      },
      { name: "accept", method: "POST", path: "/store/custom/quotes/quo_missing/accept" },
      { name: "checkout", method: "POST", path: "/store/custom/quotes/quo_missing/checkout" },
      { name: "completion", method: "POST", path: "/store/custom/quotes/quo_missing/complete" },
      { name: "an upper-case collection", method: "POST", path: "/STORE/CUSTOM/QUOTES" },
    ]
    for (const check of anonymousChecks) {
      const result = await call({ method: check.method, path: check.path, ip: ipAnon, body: {} })
      assertEqual(`unauthenticated ${check.name} is 401`, result.status, 401)
    }

    // 1b. The customer's own list (§9.5 item 2148's quote surface).
    //
    // Two rows for customer A and none for F: the list must be the caller's own
    // and the filters must be the only ones the query accepts.
    const listOlder = `quo_qverify_list_${run}_b`
    const listNewer = `quo_qverify_list_${run}_a`
    for (const [id, minutesAgo] of [
      [listNewer, 1],
      [listOlder, 5],
    ] as const) {
      await knex("quote").insert({
        id,
        owner_customer_id: owner("a"),
        status: "draft",
        process_key: createBody?.process_key ?? "fdm",
        material_key: createBody?.material_key ?? "pla",
        finish_key: createBody?.finish_key ?? "matte",
        quantity: 1,
        aggregate_version: 1,
        spec_revision: 1,
        currency_code: "ron",
        created_at: new Date(Date.now() - minutesAgo * 60_000),
        updated_at: new Date(),
      })
    }

    const ownList = await call({
      method: "GET",
      path: "/store/custom/quotes",
      token: mintToken(customerA),
      ip: ipAnon,
    })
    assertEqual("the owner lists their quotes", ownList.status, 200)
    const listed = (ownList.body?.quotes ?? []) as Json[]
    assertEqual("the list carries both rows", listed.length, 2)
    assertEqual("the list count is the filtered total", ownList.body?.count, 2)
    assertEqual("the list is newest first", listed[0]?.id, listNewer)
    assert("the list carries no storage key", !ownList.text.includes("quarantine"))

    const page = await call({
      method: "GET",
      path: "/store/custom/quotes?limit=1",
      token: mintToken(customerA),
      ip: ipAnon,
    })
    assertEqual("a bounded page answers one row", ((page.body?.quotes ?? []) as Json[]).length, 1)
    assertEqual("a bounded page still reports the total", page.body?.count, 2)

    const foreignList = await call({
      method: "GET",
      path: "/store/custom/quotes",
      token: mintToken(customerF),
      ip: ipAnon,
    })
    assertEqual("another customer lists no rows of A's", foreignList.body?.count, 0)
    assert("the foreign list names none of A's rows", !foreignList.text.includes(listNewer))

    const overLimit = await call({
      method: "GET",
      path: "/store/custom/quotes?limit=999",
      token: mintToken(customerA),
      ip: ipAnon,
    })
    assertEqual("a limit above the page size is 400", overLimit.status, 400)

    const ownerFilter = await call({
      method: "GET",
      path: `/store/custom/quotes?owner_customer_id=${owner("f")}`,
      token: mintToken(customerA),
      ip: ipAnon,
    })
    assertEqual("an owner filter in the query is 400", ownerFilter.status, 400)
    assert(
      "the 400 names owner_customer_id",
      ownerFilter.text.includes("owner_customer_id"),
      ownerFilter.text.slice(0, 160),
    )

    // The start form's menu: the same document the create route validates.
    const capabilitiesAnonymous = await call({
      method: "GET",
      path: "/store/custom/quotes/capabilities",
      ip: ipAnon,
    })
    assertEqual(
      "capabilities are not readable anonymously",
      capabilitiesAnonymous.status,
      401,
    )

    const capabilities = await call({
      method: "GET",
      path: "/store/custom/quotes/capabilities",
      token: mintToken(customerA),
      ip: ipAnon,
    })
    assertEqual("a customer reads the capabilities document", capabilities.status, 200)
    const parsedCapabilities = QuoteCapabilitiesSchema.safeParse(
      capabilities.body?.capabilities,
    )
    assert(
      "the served capabilities satisfy the contract",
      parsedCapabilities.success,
      parsedCapabilities.success
        ? ""
        : (parsedCapabilities.error.issues[0]?.message ?? "invalid"),
    )

    const notOffered = await call({
      method: "POST",
      path: "/store/custom/quotes",
      token: mintToken(customerB),
      ip: ipFor(97),
      body: { ...(createBody ?? {}), process_key: "not-a-process" },
    })
    assertEqual("an option the menu does not offer is 400", notOffered.status, 400)
    assertEqual("the refusal names the process", codeOf(notOffered), "UNKNOWN_PROCESS")

    // 2. Exact Origin for an unsafe request, bearer shape.
    const foreignOrigin = await call({
      method: "POST",
      path: "/store/custom/quotes",
      token: mintToken(customerF),
      ip: ipOrigin,
      origin: "https://evil.example",
      body: createBody ?? {},
    })
    assertEqual("a foreign Origin is refused", foreignOrigin.status, 403)
    assertEqual("a foreign Origin answers ORIGIN_NOT_ALLOWED", codeOf(foreignOrigin), "ORIGIN_NOT_ALLOWED")

    const nullOrigin = await call({
      method: "POST",
      path: "/store/custom/quotes",
      token: mintToken(customerF),
      ip: ipOrigin,
      origin: "null",
      body: createBody ?? {},
    })
    assertEqual("the opaque null Origin is refused", nullOrigin.status, 403)

    // 3. Strict bodies: a browser may not name ownership, lifecycle or money.
    const forbiddenBodies: Array<{ name: string; body: Json }> = [
      { name: "owner_customer_id", body: { ...(createBody ?? {}), owner_customer_id: "cus_attacker" } },
      { name: "status", body: { ...(createBody ?? {}), status: "sent" } },
      { name: "total_minor", body: { ...(createBody ?? {}), total_minor: 1 } },
    ]
    for (const entry of forbiddenBodies) {
      const result = await call({
        method: "POST",
        path: "/store/custom/quotes",
        token: mintToken(customerD),
        ip: ipStrictA,
        body: entry.body,
      })
      assertEqual(`a body naming ${entry.name} is 400`, result.status, 400)
      assert(
        `the 400 names ${entry.name}`,
        result.text.includes(entry.name),
        result.text.slice(0, 160),
      )
    }

    const invalidQuantity = await call({
      method: "POST",
      path: "/store/custom/quotes",
      token: mintToken(customerG),
      ip: ipStrictB,
      body: { ...(createBody ?? {}), quantity: 0 },
    })
    assertEqual("an out-of-range quantity is 400", invalidQuantity.status, 400)

    // 4. Create, replay, reuse, and the budget.
    let createdId: string | undefined
    if (!canCreate) {
      skip(
        "create / replay / budget",
        turnstileConfigured
          ? "TURNSTILE_SECRET_KEY is set: a create needs a solved challenge"
          : "QUOTE_CAPABILITIES_JSON is not set, so the server refuses to invent an option menu",
      )
    } else {
      const key = `qr${run}${"a".repeat(20)}`
      const created = await call({
        method: "POST",
        path: "/store/custom/quotes",
        token: mintToken(customerA),
        ip: ipOwnerA,
        idempotencyKey: key,
        body: createBody,
      })
      assertEqual("a bearer create with no Origin is allowed", created.status, 201)
      createdId = quoteIdOf(created)
      assert("the create returns a quote id", typeof createdId === "string")

      const quote = (created.body?.quote ?? {}) as Json
      assertEqual("a new quote is a draft", quote.status, "draft")
      assertEqual("a new quote starts at aggregate version 1", quote.aggregate_version, 1)
      assertEqual("a new quote starts at spec revision 1", quote.spec_revision, 1)
      assert("a new quote carries no price", quote.pricing === null)
      assert(
        "the response carries no owner, key or hash",
        !created.text.includes(customerA) &&
          !created.text.includes("staging_key") &&
          !created.text.includes("quarantine_key") &&
          !created.text.includes(key),
      )

      const replay = await call({
        method: "POST",
        path: "/store/custom/quotes",
        token: mintToken(customerA),
        ip: ipOwnerA,
        idempotencyKey: key,
        body: createBody,
      })
      assertEqual("a replay answers the stored status", replay.status, 201)
      assertEqual("a replay is marked replayed", replay.headers.get("idempotent-replayed"), "true")
      assertEqual("a replay returns the same quote", quoteIdOf(replay), createdId)

      const reused = await call({
        method: "POST",
        path: "/store/custom/quotes",
        token: mintToken(customerA),
        ip: ipOwnerA,
        idempotencyKey: key,
        body: { ...createBody, customer_notes: "a different body" },
      })
      assertEqual("a reused key with a different body is 409", reused.status, 409)
      assertEqual("a reused key answers IDEMPOTENCY_KEY_REUSED", codeOf(reused), "IDEMPOTENCY_KEY_REUSED")

      const malformedKey = await call({
        method: "POST",
        path: "/store/custom/quotes",
        token: mintToken(customerC),
        ip: ipMalformed,
        idempotencyKey: "short",
        body: createBody,
      })
      assertEqual("a malformed idempotency key is 400", malformedKey.status, 400)
      assertEqual(
        "a malformed key answers IDEMPOTENCY_KEY_INVALID",
        codeOf(malformedKey),
        "IDEMPOTENCY_KEY_INVALID",
      )

      // One customer, four creates: the §8.7.3 I budget is 5/h with a burst of 3.
      const burst: number[] = []
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const result = await call({
          method: "POST",
          path: "/store/custom/quotes",
          token: mintToken(customerE),
          ip: ipBurst,
          body: createBody,
        })
        burst.push(result.status)
        if (attempt === 3) {
          assertEqual("the fourth create in the burst is 429", result.status, 429)
          assertEqual("the refusal answers RATE_LIMITED", codeOf(result), "RATE_LIMITED")
          assert(
            "the refusal carries Retry-After",
            Number(result.headers.get("retry-after") ?? "0") > 0,
            String(result.headers.get("retry-after")),
          )
        }
      }
      assert(
        "the first three creates in the burst are allowed",
        burst.slice(0, 3).every((status) => status === 201),
        burst.join(","),
      )

      const oversize = await call({
        method: "POST",
        path: "/store/custom/quotes",
        token: mintToken(customerH),
        ip: ipOversize,
        rawBody: JSON.stringify({ ...createBody, customer_notes: "x".repeat(20_000) }),
      })
      assertEqual("a 20 KB body is refused by the parser", oversize.status, 413)

      // 5. Session-cookie shape: a browser mutation must carry an allowlisted Origin.
      const sessionToken = mintToken(owner("session"))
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
        path: "/store/custom/quotes",
        cookie,
        ip: ipSession,
        body: createBody,
      })
      assertEqual("a cookied mutation without Origin is 403", cookieNoOrigin.status, 403)
      assertEqual(
        "a cookied mutation without Origin answers ORIGIN_REQUIRED",
        codeOf(cookieNoOrigin),
        "ORIGIN_REQUIRED",
      )

      if (allowedOrigin) {
        const cookieWithOrigin = await call({
          method: "POST",
          path: "/store/custom/quotes",
          cookie,
          ip: ipSession,
          origin: allowedOrigin,
          body: createBody,
        })
        assertEqual("a cookied mutation from the storefront origin is allowed", cookieWithOrigin.status, 201)
      } else {
        skip("a cookied mutation from the storefront origin", "STORE_CORS is empty in this checkout")
      }

      await fetch(`${baseUrl}/auth/session`, {
        method: "DELETE",
        headers: { cookie, "x-forwarded-for": ipSession },
      })
    }

    if (!createdId) {
      skip("owner reads", "no quote was created (see the create SKIP reason)")
    } else {
      // 6. Owner reads, and one byte-identical 404 for foreign and missing.
      const ownRead = await call({
        method: "GET",
        path: `/store/custom/quotes/${createdId}`,
        token: mintToken(customerA),
        ip: ipAnon,
      })
      assertEqual("the owner reads their quote", ownRead.status, 200)
      const ownQuote = (ownRead.body?.quote ?? {}) as Json
      assertEqual("the read returns the created quote", ownQuote.id, createdId)
      assert("the read carries an event trail", Array.isArray(ownQuote.events) && ownQuote.events.length > 0)
      assertEqual("a draft has no assets", (ownQuote.assets as unknown[]).length, 0)
      assert("a draft has no analysis", ownQuote.analysis === null)

      const upperRead = await call({
        method: "GET",
        path: `/STORE/CUSTOM/QUOTES/${createdId}`,
        token: mintToken(customerA),
        ip: ipAnon,
      })
      assertEqual("an upper-case path reaches the same route", upperRead.status, 200)

      const foreignRead = await call({
        method: "GET",
        path: `/store/custom/quotes/${createdId}`,
        token: mintToken(customerF),
        ip: ipAnon,
      })
      const missingRead = await call({
        method: "GET",
        path: "/store/custom/quotes/quo_00000000000000000000000000",
        token: mintToken(customerF),
        ip: ipAnon,
      })
      assertEqual("a foreign read is 404", foreignRead.status, 404)
      assertEqual("a foreign read answers QUOTE_NOT_FOUND", codeOf(foreignRead), "QUOTE_NOT_FOUND")
      assertEqual(
        "a foreign read and a missing read are byte-identical",
        foreignRead.text,
        missingRead.text,
      )

      // 7. Analysis read.
      const ownAnalysis = await call({
        method: "GET",
        path: `/store/custom/quotes/${createdId}/analysis`,
        token: mintToken(customerA),
        ip: ipAnon,
      })
      assertEqual("the owner reads the analysis", ownAnalysis.status, 200)
      assert("the draft analysis is null", ownAnalysis.body?.analysis === null)
      assert("the draft carries no price", ownAnalysis.body?.pricing === null)

      const foreignAnalysis = await call({
        method: "GET",
        path: `/store/custom/quotes/${createdId}/analysis`,
        token: mintToken(customerF),
        ip: ipAnon,
      })
      const missingAnalysis = await call({
        method: "GET",
        path: "/store/custom/quotes/quo_00000000000000000000000000/analysis",
        token: mintToken(customerF),
        ip: ipAnon,
      })
      assertEqual("a foreign analysis read is 404", foreignAnalysis.status, 404)
      assertEqual(
        "a foreign analysis read and a missing one are byte-identical",
        foreignAnalysis.text,
        missingAnalysis.text,
      )

      // 8. Upload intent: ownership, format, content type, then the storage gate.
      const foreignIntent = await call({
        method: "POST",
        path: `/store/custom/quotes/${createdId}/assets/upload-intents`,
        token: mintToken(customerF),
        ip: ipIntentF,
        body: { extension: "stl", byte_size: 1024, display_filename: "a.stl" },
      })
      assertEqual("a foreign upload intent is 404", foreignIntent.status, 404)
      assertEqual("a foreign upload intent answers QUOTE_NOT_FOUND", codeOf(foreignIntent), "QUOTE_NOT_FOUND")

      const wrongExtension = await call({
        method: "POST",
        path: `/store/custom/quotes/${createdId}/assets/upload-intents`,
        token: mintToken(customerA),
        ip: ipIntentA,
        body: { extension: "png", byte_size: 1024, display_filename: "a.png" },
      })
      assertEqual("an unlisted extension is 400", wrongExtension.status, 400)

      const wrongType = await call({
        method: "POST",
        path: `/store/custom/quotes/${createdId}/assets/upload-intents`,
        token: mintToken(customerA),
        ip: ipIntentA,
        body: {
          extension: "stl",
          byte_size: 1024,
          declared_content_type: "application/octet-stream",
          display_filename: "a.stl",
        },
      })
      assertEqual("a mismatched declared content type is 400", wrongType.status, 400)
      assertEqual("the mismatch answers CONTENT_TYPE_MISMATCH", codeOf(wrongType), "CONTENT_TYPE_MISMATCH")

      const validIntent = await call({
        method: "POST",
        path: `/store/custom/quotes/${createdId}/assets/upload-intents`,
        token: mintToken(customerA),
        ip: ipIntentA,
        body: { extension: "stl", byte_size: 1024, display_filename: "bust.stl" },
      })
      if (storageConfigured) {
        assertEqual("a valid upload intent is 201", validIntent.status, 201)
        const intent = (validIntent.body?.upload_intent ?? {}) as Json
        const required = (intent.required_headers ?? {}) as Json
        assertEqual("the intent signs one conditional PUT", required["if-none-match"], "*")
        assert(
          "the intent never names a storage key",
          !validIntent.text.includes("staging_key") && !validIntent.text.includes("quarantine_key"),
        )
      } else {
        assertEqual("an unconfigured private store answers 503", validIntent.status, 503)
        assertEqual("the 503 is MEDIA_NOT_CONFIGURED", codeOf(validIntent), "MEDIA_NOT_CONFIGURED")
        assert(
          "the 503 never names an env variable",
          !validIntent.text.includes("R2_"),
          validIntent.text.slice(0, 120),
        )
      }

      // 9. Finalize: the asset must exist under this quote.
      const unknownAsset = await call({
        method: "POST",
        path: `/store/custom/quotes/${createdId}/assets/qasset_00000000000000000000000000/finalize`,
        token: mintToken(customerA),
        ip: ipFinalize,
        body: { claimed_byte_size: 1024 },
      })
      assertEqual("finalize on an unknown asset is 404", unknownAsset.status, 404)
      assertEqual("finalize on an unknown asset answers ASSET_NOT_FOUND", codeOf(unknownAsset), "ASSET_NOT_FOUND")

      const invalidClaim = await call({
        method: "POST",
        path: `/store/custom/quotes/${createdId}/assets/qasset_00000000000000000000000000/finalize`,
        token: mintToken(customerA),
        ip: ipFinalize,
        body: { claimed_byte_size: 0 },
      })
      assertEqual("an invalid finalize claim is 400", invalidClaim.status, 400)

      // 10. Acceptance: a draft cannot be accepted, and the body is exact.
      const acceptBody = {
        expected_aggregate_version: 1,
        accepted_spec_revision: 1,
        snapshot_sha256: "a".repeat(64),
      }
      const notSent = await call({
        method: "POST",
        path: `/store/custom/quotes/${createdId}/accept`,
        token: mintToken(customerA),
        ip: ipAcceptA,
        body: acceptBody,
      })
      assertEqual("accepting a draft is 409", notSent.status, 409)
      assertEqual("accepting a draft answers QUOTE_NOT_SENT", codeOf(notSent), "QUOTE_NOT_SENT")

      const acceptWithPrice = await call({
        method: "POST",
        path: `/store/custom/quotes/${createdId}/accept`,
        token: mintToken(customerA),
        ip: ipAcceptA,
        body: { ...acceptBody, unit_minor: 1 },
      })
      assertEqual("an acceptance naming a price is 400", acceptWithPrice.status, 400)

      const foreignAccept = await call({
        method: "POST",
        path: `/store/custom/quotes/${createdId}/accept`,
        token: mintToken(customerF),
        ip: ipAcceptF,
        body: acceptBody,
      })
      const missingAccept = await call({
        method: "POST",
        path: "/store/custom/quotes/quo_00000000000000000000000000/accept",
        token: mintToken(customerF),
        ip: ipAcceptF,
        body: acceptBody,
      })
      assertEqual("a foreign acceptance is 404", foreignAccept.status, 404)
      assertEqual(
        "a foreign acceptance and a missing one are byte-identical",
        foreignAccept.text,
        missingAccept.text,
      )

      // 11. Checkout: an accepted quote is required, the body is empty and strict.
      const notAccepted = await call({
        method: "POST",
        path: `/store/custom/quotes/${createdId}/checkout`,
        token: mintToken(customerA),
        ip: ipCheckoutA,
        body: {},
      })
      assertEqual("checking out a draft is 409", notAccepted.status, 409)
      assertEqual("checking out a draft answers QUOTE_NOT_ACCEPTED", codeOf(notAccepted), "QUOTE_NOT_ACCEPTED")

      const checkoutWithAmount = await call({
        method: "POST",
        path: `/store/custom/quotes/${createdId}/checkout`,
        token: mintToken(customerA),
        ip: ipCheckoutA,
        body: { amount_minor: 1 },
      })
      assertEqual("a checkout body naming an amount is 400", checkoutWithAmount.status, 400)

      const foreignCheckout = await call({
        method: "POST",
        path: `/store/custom/quotes/${createdId}/checkout`,
        token: mintToken(customerF),
        ip: ipCheckoutF,
        body: {},
      })
      const missingCheckout = await call({
        method: "POST",
        path: "/store/custom/quotes/quo_00000000000000000000000000/checkout",
        token: mintToken(customerF),
        ip: ipCheckoutF,
        body: {},
      })
      assertEqual("a foreign checkout is 404", foreignCheckout.status, 404)
      assertEqual(
        "a foreign checkout and a missing one are byte-identical",
        foreignCheckout.text,
        missingCheckout.text,
      )

      // 11b. Completion: an unconverted quote is refused, a foreign one is 404,
      // the body is strict, and a foreign completion is indistinguishable from a
      // missing one — the same uniform 404 the checkout route answers.
      const completeDraft = await call({
        method: "POST",
        path: `/store/custom/quotes/${createdId}/complete`,
        token: mintToken(customerA),
        ip: ipCompleteA,
        body: {},
      })
      assertEqual("completing an unconverted quote is 409", completeDraft.status, 409)
      assertEqual(
        "completing an unconverted quote answers QUOTE_NOT_CONVERTED",
        codeOf(completeDraft),
        "QUOTE_NOT_CONVERTED",
      )

      const completeWithAmount = await call({
        method: "POST",
        path: `/store/custom/quotes/${createdId}/complete`,
        token: mintToken(customerA),
        ip: ipCompleteA,
        body: { amount_minor: 1 },
      })
      assertEqual("a completion body naming an amount is 400", completeWithAmount.status, 400)

      const foreignComplete = await call({
        method: "POST",
        path: `/store/custom/quotes/${createdId}/complete`,
        token: mintToken(customerF),
        ip: ipCompleteF,
        body: {},
      })
      const missingComplete = await call({
        method: "POST",
        path: "/store/custom/quotes/quo_00000000000000000000000000/complete",
        token: mintToken(customerF),
        ip: ipCompleteF,
        body: {},
      })
      assertEqual("a foreign completion is 404", foreignComplete.status, 404)
      assertEqual(
        "a foreign completion and a missing one are byte-identical",
        foreignComplete.text,
        missingComplete.text,
      )
    }

    // 12. The analysis-failure sink: signature, clock, nonce, vocabulary, 404.
    const unknownAssetId = "qasset_00000000000000000000000000"
    const report = {
      job_id: randomUUID(),
      asset_id: unknownAssetId,
      spec_revision: 1,
      failure_code: "timeout" as const,
    }

    const unsigned = await call({
      method: "POST",
      path: "/internal/custom/quotes/analysis-failures",
      ip: ipAnon,
      body: report,
    })
    assertEqual("an unsigned failure report is 401", unsigned.status, 401)
    assertEqual("an unsigned report answers FAILURE_AUTH_MISSING", codeOf(unsigned), "FAILURE_AUTH_MISSING")

    const wrongKey = await call({
      method: "POST",
      path: "/internal/custom/quotes/analysis-failures",
      ip: ipAnon,
      body: report,
      headers: sign(report, { keyId: "unknown-key" }),
    })
    assertEqual("an unknown signing key is 401", wrongKey.status, 401)
    assertEqual("an unknown key answers FAILURE_KEY_UNKNOWN", codeOf(wrongKey), "FAILURE_KEY_UNKNOWN")

    const stale = await call({
      method: "POST",
      path: "/internal/custom/quotes/analysis-failures",
      ip: ipAnon,
      body: report,
      headers: sign(report, { now: new Date(Date.now() - 6 * 60 * 1000) }),
    })
    assertEqual("a six-minute-old report is 401", stale.status, 401)
    assertEqual(
      "a stale report answers FAILURE_TIMESTAMP_INVALID",
      codeOf(stale),
      "FAILURE_TIMESTAMP_INVALID",
    )

    const arbitraryCode = { ...report, failure_code: "stack_trace" }
    const badVocabulary = await call({
      method: "POST",
      path: "/internal/custom/quotes/analysis-failures",
      ip: ipAnon,
      body: arbitraryCode,
      headers: sign(arbitraryCode),
    })
    assertEqual("an arbitrary failure code is 400", badVocabulary.status, 400)
    assertEqual(
      "the refusal is INVALID_ANALYSIS_FAILURE",
      codeOf(badVocabulary),
      "INVALID_ANALYSIS_FAILURE",
    )

    const extraField = { ...report, details: "/tmp/secret/stack.txt" }
    const withDetails = await call({
      method: "POST",
      path: "/internal/custom/quotes/analysis-failures",
      ip: ipAnon,
      body: extraField,
      headers: sign(extraField),
    })
    assertEqual("a report carrying details is 400", withDetails.status, 400)

    const missingAsset = await call({
      method: "POST",
      path: "/internal/custom/quotes/analysis-failures",
      ip: ipAnon,
      body: report,
      headers: sign(report),
    })
    assertEqual("a report for an unknown asset is 404", missingAsset.status, 404)
    assertEqual("an unknown asset answers ASSET_NOT_FOUND", codeOf(missingAsset), "ASSET_NOT_FOUND")

    const oversizeReport = await call({
      method: "POST",
      path: "/internal/custom/quotes/analysis-failures",
      ip: ipAnon,
      rawBody: JSON.stringify({ ...report, pad: "x".repeat(20_000) }),
    })
    assertEqual("a 20 KB report is refused by the parser", oversizeReport.status, 413)

    // A real fixture: one quote with one asset in `processing`.
    const fixtureQuoteId = `quo_qverify_${run}`
    const fixtureAssetId = `qasset_qverify_${run}`
    const fixtureJobId = randomUUID()
    await knex("quote").insert({
      id: fixtureQuoteId,
      owner_customer_id: owner("internal"),
      status: "processing",
      process_key: createBody?.process_key ?? "fdm",
      material_key: createBody?.material_key ?? "pla",
      finish_key: createBody?.finish_key ?? "matte",
      quantity: 1,
      aggregate_version: 2,
      spec_revision: 1,
      currency_code: "ron",
    })
    await knex("quote_asset").insert({
      id: fixtureAssetId,
      quote_id: fixtureQuoteId,
      public_asset_id: randomUUID(),
      role: "model",
      spec_revision: 1,
      original_filename: "fixture.stl",
      extension: "stl",
      declared_content_type: "model/stl",
      quarantine_key: `v1/quotes/${fixtureQuoteId}/quarantine/fixture.stl`,
      claimed_byte_size: 1024,
      byte_size: 1024,
      sha256: "a".repeat(64),
      state: "processing",
      analysis_job_id: fixtureJobId,
      parse_attempt_count: 0,
      virus_scan_state: "pending",
    })

    const fixtureReport = {
      job_id: fixtureJobId,
      asset_id: fixtureAssetId,
      spec_revision: 1,
      failure_code: "timeout" as const,
    }
    const nonce = randomBytes(16).toString("hex")
    const recorded = await call({
      method: "POST",
      path: "/internal/custom/quotes/analysis-failures",
      ip: ipAnon,
      body: fixtureReport,
      headers: sign(fixtureReport, { nonce }),
    })
    assertEqual("a signed report against a processing asset is 200", recorded.status, 200)
    assertEqual("the report is not terminal on the first attempt", recorded.body?.terminal, false)
    assert(
      "the asset left `processing` (or was immediately requeued)",
      recorded.body?.state === "retryable_error" || recorded.body?.state === "processing",
      String(recorded.body?.state),
    )
    assert("the response names no storage key", !recorded.text.includes("v1/quotes/"))

    const replayed = await call({
      method: "POST",
      path: "/internal/custom/quotes/analysis-failures",
      ip: ipAnon,
      body: fixtureReport,
      headers: sign(fixtureReport, { nonce }),
    })
    assertEqual("a replayed nonce is 409", replayed.status, 409)
    assertEqual("a replayed nonce answers FAILURE_REPLAYED", codeOf(replayed), "FAILURE_REPLAYED")

    const repeated = await call({
      method: "POST",
      path: "/internal/custom/quotes/analysis-failures",
      ip: ipAnon,
      body: fixtureReport,
      headers: sign(fixtureReport),
    })
    assertEqual("the same report with a fresh nonce is refused by the row's state", repeated.status, 409)
    assert(
      "the refusal is a coded lifecycle conflict",
      codeOf(repeated) === "ASSET_NOT_PROCESSING" || codeOf(repeated) === "STALE_JOB",
      String(codeOf(repeated)),
    )
  } finally {
    await purgeFixtures()
  }

  const verdict = failures.length === 0 ? "OK" : `${failures.length} problem(s)`
  console.log(`\n${passes} passed, ${failures.length} failed, ${skipped} skipped — ${verdict}`)
  if (failures.length > 0) {
    for (const failure of failures) console.log(`  - ${failure}`)
    throw new Error(`verify:quote-routes found ${failures.length} problem(s)`)
  }
}
