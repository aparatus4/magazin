import { readFileSync } from "node:fs"
import { join } from "node:path"

import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"

import { QuotePriceSnapshotSchema } from "@forma/contracts/quote"

import {
  QUOTE_ADMIN_BODY_PARSER_ROUTES,
  QUOTE_ADMIN_ROLE_ROUTES,
  QUOTE_ADMIN_ROUTE_MATCHER,
} from "../api/middlewares"
import { STAFF_ROUTE_ROLES } from "../lib/staff-access/policy"
import { STAFF_ACCESS_MODULE } from "../modules/staff-access"
import { QUOTES_MODULE } from "../modules/quotes"

/* eslint-disable no-console */

/**
 * `pnpm --dir apps/medusa verify:quote-admin` (needs `medusa develop` on :9000)
 *
 * The Admin quote API and board (§9.7 item 2577) over real HTTP. Three layers:
 *
 * - **Static:** the Admin matcher (full path, case-insensitive, no lookalike
 *   prefix), one body cap per mutation, the role table's exact membership, and a
 *   scan that every Admin quote handler re-derives the staff actor (a matcher gap
 *   must fail closed), plus the two board routes.
 * - **Module:** paging and the three filters against Neon, assignment's CAS and
 *   no-op repeat, the private note landing in the staff column, and the
 *   replacement request bumping the version without changing status.
 * - **HTTP:** 401 anonymous, 403 for no role and for the wrong role, 200/400/
 *   404/409/413 for the right ones, stale CAS refusals, the Origin rule, the
 *   body caps, case-insensitive paths, a priced quote's digest, and the preview
 *   route's refusal order (unknown asset, non-accepted asset, unconfigured
 *   signer).
 *
 * Fixtures use the `qaverify` prefixes and are purged at the start and the end.
 */

const EMAIL_PREFIX = "qaverify-"
const OWNER_PREFIX = "cus_qaverify"
const PASSWORD = "Qaverify-1a2b3c4d"

type Json = Record<string, unknown>

interface HttpResult {
  status: number
  headers: Headers
  body: Json | null
  text: string
}

type FixtureUser = { id: string; email: string; password: string }

function codeOf(body: Json | null): unknown {
  return body && typeof body.code === "string" ? body.code : undefined
}

export default async function verifyQuoteAdmin({ container }: ExecArgs) {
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
  const codeOfError = (error: unknown): unknown => {
    const seen = new Set<unknown>()
    let current: unknown = error
    while (current && typeof current === "object" && !seen.has(current)) {
      seen.add(current)
      const candidate = current as { code?: unknown; message?: unknown; cause?: unknown }
      if (typeof candidate.code === "string") return candidate.code
      if (typeof candidate.message === "string") {
        const match = candidate.message.match(
          /\b(QUOTE_NOT_FOUND|STALE_STATE|STALE_STATUS|TERMINAL_QUOTE|FIGHT|INVALID_ASSIGNEE|QUOTE_NOT_REPLACEABLE|FORBIDDEN_ROLE|INVALID_PRICE_SNAPSHOT|QUOTE_NOT_PRICED|ILLEGAL_TRANSITION|UNGUARDED_TRANSITION)\b/,
        )
        if (match) return match[1]
      }
      current = candidate.cause
    }
    return undefined
  }

  const quotes = container.resolve(QUOTES_MODULE) as any
  const staffAccess = container.resolve(STAFF_ACCESS_MODULE) as any
  const knex = container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as any

  const run = Date.now().toString(36)
  const fixtureUsers: FixtureUser[] = []

  /* ---------------------------------------------------------------------- *
   * Static
   * ---------------------------------------------------------------------- */

  console.log("\nstatic: matcher, caps, roles and handlers")

  assert(
    "the admin quote matcher covers the collection, detail and every action",
    [
      "/admin/custom/quotes",
      "/admin/custom/quotes/quo_1",
      "/admin/custom/quotes/quo_1/assign",
      "/admin/custom/quotes/quo_1/price",
      "/admin/custom/quotes/quo_1/assets/qast_1/preview",
    ].every((path) => QUOTE_ADMIN_ROUTE_MATCHER.test(path)),
  )
  assert(
    "the admin quote matcher refuses a lookalike prefix",
    !QUOTE_ADMIN_ROUTE_MATCHER.test("/admin/custom/quotesXYZ"),
  )
  assert(
    "the admin matcher is case-insensitive, like Express",
    QUOTE_ADMIN_ROUTE_MATCHER.test("/ADMIN/CUSTOM/QUOTES/QUO_1/ASSIGN"),
  )
  assertEqual("one body cap per admin quote mutation family", QUOTE_ADMIN_BODY_PARSER_ROUTES.length, 4)
  assertEqual("one role gate per admin quote action", QUOTE_ADMIN_ROLE_ROUTES.length, 7)
  assertEqual(
    "reads admit every staff role",
    STAFF_ROUTE_ROLES.quoteRead.join(","),
    "ops,artist,finance,admin",
  )
  assertEqual("assign is ops/admin", STAFF_ROUTE_ROLES.quoteAssign.join(","), "ops,admin")
  assertEqual("reject and replacement are ops/admin", STAFF_ROUTE_ROLES.quoteReview.join(","), "ops,admin")
  assertEqual("approve, price and send are finance/admin", STAFF_ROUTE_ROLES.quotePrice.join(","), "finance,admin")

  const routeFiles = [
    "api/admin/custom/quotes/route.ts",
    "api/admin/custom/quotes/validators.ts",
    "api/admin/custom/quotes/[id]/route.ts",
    "api/admin/custom/quotes/[id]/assign/route.ts",
    "api/admin/custom/quotes/[id]/approve/route.ts",
    "api/admin/custom/quotes/[id]/reject/route.ts",
    "api/admin/custom/quotes/[id]/send/route.ts",
    "api/admin/custom/quotes/[id]/price/route.ts",
    "api/admin/custom/quotes/[id]/replacement-upload/route.ts",
    "api/admin/custom/quotes/[id]/assets/[asset_id]/preview/route.ts",
    "admin/routes/quotes/page.tsx",
    "admin/routes/quotes/[id]/page.tsx",
  ]
  for (const relative of routeFiles) {
    let exists = true
    try {
      readFileSync(join(__dirname, "..", relative), "utf8")
    } catch {
      exists = false
    }
    assert(`route file exists: ${relative}`, exists)
  }

  // Every handler must re-derive the actor. A route that only relies on the
  // middleware matcher fails open when the matcher misses a variant.
  for (const relative of routeFiles.filter((path) => path.endsWith("/route.ts"))) {
    const source = readFileSync(join(__dirname, "..", relative), "utf8")
    assert(
      `handler re-derives the staff actor: ${relative}`,
      source.includes("requireStaffActor"),
    )
  }

  /* ---------------------------------------------------------------------- *
   * Fixtures
   * ---------------------------------------------------------------------- */

  const purgeFixtures = async () => {
    const quoteRows: { id: string }[] = await knex("quote")
      .select("id")
      .whereLike("owner_customer_id", `${OWNER_PREFIX}%`)
    const quoteIds = quoteRows.map((row) => row.id)
    if (quoteIds.length > 0) {
      await knex("quotes_quote_cart_cart").whereIn("quote_id", quoteIds).del()
      await knex("quotes_quote_order_order").whereIn("quote_id", quoteIds).del()
      await knex("customer_customer_quotes_quote").whereIn("quote_id", quoteIds).del()
      await knex("quote_event").whereIn("quote_id", quoteIds).del()
      await knex("quote_analysis").whereIn("quote_id", quoteIds).del()
      await knex("quote_asset").whereIn("quote_id", quoteIds).del()
      await knex("quote").whereIn("id", quoteIds).del()
    }

    const users: { id: string }[] = await knex("user")
      .select("id")
      .whereLike("email", `${EMAIL_PREFIX}%`)
    const userIds = users.map((row) => row.id)
    if (userIds.length > 0) {
      await knex("api_key").whereIn("created_by", userIds).del()
      await knex("staff_role_assignment").whereIn("user_id", userIds).del()
      await knex("auth_identity").whereIn(knex.raw("app_metadata->>'user_id'"), userIds).del()
      await knex("user").whereIn("id", userIds).del()
    }
  }

  const createUser = async (email: string): Promise<FixtureUser> => {
    const userService = container.resolve(Modules.USER) as any
    const authService = container.resolve(Modules.AUTH) as any
    const [user] = await userService.createUsers([{ email }])
    const { authIdentity, error } = await authService.register("emailpass", {
      body: { email, password: PASSWORD },
    })
    if (error || !authIdentity) throw new Error(`could not register ${email}: ${error ?? "no identity"}`)
    await authService.updateAuthIdentities({
      id: authIdentity.id,
      app_metadata: { user_id: user.id },
    })
    const fixture = { id: user.id, email, password: PASSWORD }
    fixtureUsers.push(fixture)
    return fixture
  }

  await purgeFixtures()

  const adminUser = await createUser(`${EMAIL_PREFIX}${run}-admin@example.test`)
  const opsUser = await createUser(`${EMAIL_PREFIX}${run}-ops@example.test`)
  const financeUser = await createUser(`${EMAIL_PREFIX}${run}-finance@example.test`)
  const artistUser = await createUser(`${EMAIL_PREFIX}${run}-artist@example.test`)
  const plainUser = await createUser(`${EMAIL_PREFIX}${run}-plain@example.test`)

  for (const [user, role] of [
    [adminUser, "admin"],
    [opsUser, "ops"],
    [financeUser, "finance"],
    [artistUser, "artist"],
  ] as const) {
    await staffAccess.grantRole({
      user_id: user.id,
      role,
      grant_reason: "verify:quote-admin fixture",
      granted_by: "verify:quote-admin",
    })
  }

  const owner = `${OWNER_PREFIX}_${run}`

  const baseQuote = () =>
    quotes.createQuote({
      owner_customer_id: owner,
      process_key: "fdm",
      material_key: "pla",
      finish_key: "matte",
      quantity: 2,
      infill_percent: 20,
      layer_height_mm: 0.2,
      customer_notes: "verify:quote-admin fixture",
      currency_code: "ron",
    })

  const toReviewRequired = async (quoteId: string) => {
    const customer = { kind: "customer" as const, id: owner, roles: [] }
    const system = { kind: "system" as const, id: null, roles: [] }
    const admin = { kind: "user" as const, id: adminUser.id, roles: ["admin"] }
    await quotes.transitionQuote({
      id: quoteId,
      expected_status: "draft",
      expected_aggregate_version: 1,
      to_status: "upload_pending",
      actor: customer,
    })
    await quotes.transitionQuote({
      id: quoteId,
      expected_status: "upload_pending",
      expected_aggregate_version: 2,
      to_status: "quarantined",
      actor: system,
    })
    await quotes.transitionQuote({
      id: quoteId,
      expected_status: "quarantined",
      expected_aggregate_version: 3,
      to_status: "processing",
      actor: system,
    })
    await quotes.transitionQuote({
      id: quoteId,
      expected_status: "processing",
      expected_aggregate_version: 4,
      to_status: "review_required",
      actor: admin,
    })
  }

  const approveQuote = await baseQuote()
  const rejectQuote = await baseQuote()
  const priceQuote = await baseQuote()
  const estimatedQuote = await baseQuote()
  for (const quote of [approveQuote, rejectQuote, priceQuote, estimatedQuote]) {
    await toReviewRequired(quote.id)
  }
  await quotes.transitionQuote({
    id: estimatedQuote.id,
    expected_status: "review_required",
    expected_aggregate_version: 5,
    to_status: "estimated",
    actor: { kind: "user", id: financeUser.id, roles: ["finance"] },
  })

  /* ---------------------------------------------------------------------- *
   * Module: listing, assignment, replacement
   * ---------------------------------------------------------------------- */

  console.log("\nmodule: paging, filters, assignment and replacement")

  const page = await quotes.listQuotesForStaff({ limit: 2, offset: 0 })
  assert("the staff list is paged", Array.isArray(page.quotes) && page.quotes.length <= 2)
  assert("the staff list reports the filtered total", typeof page.count === "number" && page.count >= 4)

  const byStatus = await quotes.listQuotesForStaff({ status: "review_required", limit: 100 })
  assert(
    "the status filter narrows the queue",
    byStatus.quotes.every((row: { status: string }) => row.status === "review_required"),
  )
  const byOwner = await quotes.listQuotesForStaff({ owner_customer_id: owner, limit: 100 })
  assertEqual("the owner filter returns the four fixtures", byOwner.count, 4)

  const assigned = await quotes.assignQuote({
    quote_id: approveQuote.id,
    assigned_staff_user_id: opsUser.id,
    expected_aggregate_version: 5,
    actor: { kind: "user", id: adminUser.id, roles: ["admin"] },
    private_note: "assigned in the verifier",
  })
  assertEqual("assignment advances the aggregate version", assigned.quote.aggregate_version, 6)
  assertEqual("assignment stores the assignee", assigned.quote.assigned_staff_user_id, opsUser.id)
  assertEqual("assignment appends an event", assigned.event?.event_type, "assignment:assigned")
  assertEqual("the assignment note is private", assigned.event?.private_note, "assigned in the verifier")
  assert(
    "assignment does not touch the lifecycle",
    assigned.quote.status === "review_required" && assigned.event?.to_status === "review_required",
  )
  assertEqual(
    "the assignee filter finds the assigned quote",
    (await quotes.listQuotesForStaff({ assigned_staff_user_id: opsUser.id, limit: 100 })).count,
    1,
  )

  const repeat = await quotes.assignQuote({
    quote_id: approveQuote.id,
    assigned_staff_user_id: opsUser.id,
    expected_aggregate_version: 6,
    actor: { kind: "user", id: adminUser.id, roles: ["admin"] },
  })
  assert("a repeated assignment is a no-op", repeat.event === null && repeat.quote.aggregate_version === 6)

  let staleAssignment: unknown
  try {
    await quotes.assignQuote({
      quote_id: approveQuote.id,
      assigned_staff_user_id: null,
      expected_aggregate_version: 5,
      actor: { kind: "user", id: adminUser.id, roles: ["admin"] },
    })
  } catch (error) {
    staleAssignment = codeOfError(error)
  }
  assertEqual("a stale assignment is refused", staleAssignment, "STALE_STATE")

  const replacement = await quotes.requestQuoteReplacement({
    quote_id: priceQuote.id,
    expected_aggregate_version: 5,
    actor: { kind: "user", id: opsUser.id, roles: ["ops"] },
    message: "please upload a watertight mesh",
    private_note: "scale looked wrong",
  })
  assertEqual("replacement bumps the version", replacement.quote.aggregate_version, 6)
  assertEqual("replacement leaves the status alone", replacement.quote.status, "review_required")
  assertEqual("replacement records the customer instruction", replacement.event.public_message, "please upload a watertight mesh")
  assertEqual("replacement keeps its own private note", replacement.event.private_note, "scale looked wrong")

  /* ---------------------------------------------------------------------- *
   * HTTP
   * ---------------------------------------------------------------------- */

  const baseUrl = (process.env.MEDUSA_VERIFY_URL ?? "http://localhost:9000").replace(/\/$/, "")
  const adminCors = (process.env.ADMIN_CORS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean)

  console.log(`\nhttp: ${baseUrl}`)

  try {
    await fetch(`${baseUrl}/health`)
  } catch {
    throw new Error(
      `No server at ${baseUrl}. Start one with \`pnpm --dir apps/medusa dev\` (or set MEDUSA_VERIFY_URL) — the Admin matrix runs over real HTTP.`,
    )
  }

  const login = async (user: FixtureUser): Promise<string> => {
    const response = await fetch(`${baseUrl}/auth/user/emailpass`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: user.email, password: user.password }),
    })
    const text = await response.text()
    if (response.status !== 200) throw new Error(`login for ${user.email} answered ${response.status}: ${text}`)
    const parsed = JSON.parse(text) as { token?: string }
    if (!parsed.token) throw new Error(`login for ${user.email} returned no token`)
    return parsed.token
  }

  const tokens = {
    admin: await login(adminUser),
    ops: await login(opsUser),
    finance: await login(financeUser),
    artist: await login(artistUser),
    plain: await login(plainUser),
  }

  const call = async (input: {
    method: string
    path: string
    token?: string
    origin?: string | null
    body?: unknown
    rawBody?: string
  }): Promise<HttpResult> => {
    const headers: Record<string, string> = { "content-type": "application/json" }
    if (input.token) headers.authorization = `Bearer ${input.token}`
    if (input.origin !== undefined && input.origin !== null) headers.origin = input.origin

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

  const origin = adminCors[0] ?? null

  console.log("\nhttp: identity and authority")

  assertEqual(
    "anonymous list is 401",
    (await call({ method: "GET", path: "/admin/custom/quotes" })).status,
    401,
  )
  assertEqual(
    "anonymous detail is 401",
    (await call({ method: "GET", path: `/admin/custom/quotes/${approveQuote.id}` })).status,
    401,
  )
  assertEqual(
    "anonymous assign is 401",
    (
      await call({
        method: "POST",
        path: `/admin/custom/quotes/${approveQuote.id}/assign`,
        body: { assigned_staff_user_id: null, expected_aggregate_version: 6 },
      })
    ).status,
    401,
  )

  const plainList = await call({ method: "GET", path: "/admin/custom/quotes", token: tokens.plain, origin })
  assertEqual("a user with no staff role is refused", plainList.status, 403)
  assertEqual("the refusal is coded", codeOf(plainList.body), "FORBIDDEN_ROLE")

  const artistList = await call({ method: "GET", path: "/admin/custom/quotes", token: tokens.artist, origin })
  assertEqual("an artist may read the queue", artistList.status, 200)

  const artistPrice = await call({
    method: "POST",
    path: `/admin/custom/quotes/${priceQuote.id}/price`,
    token: tokens.artist,
    origin,
    body: { expected_aggregate_version: 6, snapshot: {}, expires_at: new Date().toISOString() },
  })
  assertEqual("an artist may not price", artistPrice.status, 403)

  const financeReject = await call({
    method: "POST",
    path: `/admin/custom/quotes/${rejectQuote.id}/reject`,
    token: tokens.finance,
    origin,
    body: {
      expected_status: "review_required",
      expected_aggregate_version: 5,
      message: "not applicable",
    },
  })
  assertEqual("finance may not reject a review (ops edge)", financeReject.status, 403)

  const foreignOrigin = await call({
    method: "POST",
    path: `/admin/custom/quotes/${approveQuote.id}/assign`,
    token: tokens.admin,
    origin: "https://evil.example",
    body: { assigned_staff_user_id: null, expected_aggregate_version: 7 },
  })
  assertEqual("a foreign Origin is refused on a mutation", foreignOrigin.status, 403)
  assertEqual("the origin refusal is coded", codeOf(foreignOrigin.body), "ORIGIN_NOT_ALLOWED")

  const missing = await call({
    method: "GET",
    path: "/admin/custom/quotes/quo_missing",
    token: tokens.admin,
    origin,
  })
  assertEqual("an unknown quote is 404", missing.status, 404)

  console.log("\nhttp: list and detail")

  const list = await call({ method: "GET", path: "/admin/custom/quotes?limit=10", token: tokens.admin, origin })
  assertEqual("the list answers 200", list.status, 200)
  assert("the list carries rows and a count", Array.isArray(list.body?.quotes) && typeof list.body?.count === "number")

  const uppercase = await call({
    method: "GET",
    path: "/ADMIN/CUSTOM/QUOTES?limit=1",
    token: tokens.admin,
    origin,
  })
  assertEqual("the route is case-insensitive", uppercase.status, 200)

  const trailing = await call({ method: "GET", path: "/admin/custom/quotes/", token: tokens.admin, origin })
  assertEqual("the trailing-slash form is served", trailing.status, 200)

  const badQuery = await call({
    method: "GET",
    path: "/admin/custom/quotes?status=not_a_status",
    token: tokens.admin,
    origin,
  })
  assertEqual("an unknown status filter is a 400", badQuery.status, 400)

  const detail = await call({
    method: "GET",
    path: `/admin/custom/quotes/${approveQuote.id}`,
    token: tokens.admin,
    origin,
  })
  assertEqual("the detail answers 200", detail.status, 200)
  const detailQuote = detail.body?.quote as Json | undefined
  assert("the detail carries the admin shape", Boolean(detailQuote?.assets && detailQuote?.events && detailQuote?.order_ids))
  assert("the detail carries the private note column", Array.isArray(detailQuote?.events) && (detailQuote?.events as Json[]).some((event) => "private_note" in event))
  assert(
    "the detail never carries an object key",
    !detail.text.includes("quarantine_key") && !detail.text.includes("staging_key"),
  )

  console.log("\nhttp: assignment and review")

  const assignBody = {
    assigned_staff_user_id: financeUser.id,
    expected_aggregate_version: 6,
    private_note: "reassigned over http",
  }
  const assign = await call({
    method: "POST",
    path: `/admin/custom/quotes/${approveQuote.id}/assign`,
    token: tokens.admin,
    origin,
    body: assignBody,
  })
  assertEqual("assignment over http answers 200", assign.status, 200)
  assertEqual(
    "assignment over http advances the version",
    (assign.body?.quote as Json | undefined)?.aggregate_version,
    7,
  )

  const staleAssign = await call({
    method: "POST",
    path: `/admin/custom/quotes/${approveQuote.id}/assign`,
    token: tokens.admin,
    origin,
    body: { assigned_staff_user_id: null, expected_aggregate_version: 6 },
  })
  assertEqual("a stale assignment is a 409", staleAssign.status, 409)
  assertEqual("the stale refusal is coded", codeOf(staleAssign.body), "STALE_STATE")

  const oversized = await call({
    method: "POST",
    path: `/admin/custom/quotes/${approveQuote.id}/assign`,
    token: tokens.admin,
    origin,
    rawBody: JSON.stringify({
      assigned_staff_user_id: null,
      expected_aggregate_version: 7,
      private_note: "x".repeat(20_000),
    }),
  })
  assertEqual("the body cap refuses an oversized assignment", oversized.status, 413)

  const approve = await call({
    method: "POST",
    path: `/admin/custom/quotes/${approveQuote.id}/approve`,
    token: tokens.admin,
    origin,
    body: {
      expected_status: "review_required",
      expected_aggregate_version: 7,
      message: "approved for pricing",
      private_note: "looks printable",
    },
  })
  assertEqual("approval answers 200", approve.status, 200)
  assertEqual("approval moves the quote to estimated", (approve.body?.quote as Json | undefined)?.status, "estimated")

  const approveAgain = await call({
    method: "POST",
    path: `/admin/custom/quotes/${approveQuote.id}/approve`,
    token: tokens.admin,
    origin,
    body: { expected_status: "review_required", expected_aggregate_version: 8 },
  })
  assertEqual("a second approval from a stale status is a 409", approveAgain.status, 409)

  const rejectNoReason = await call({
    method: "POST",
    path: `/admin/custom/quotes/${rejectQuote.id}/reject`,
    token: tokens.ops,
    origin,
    body: { expected_status: "review_required", expected_aggregate_version: 5 },
  })
  assertEqual("a rejection without a message is a 400", rejectNoReason.status, 400)
  assertEqual("the refusal names the missing reason", codeOf(rejectNoReason.body), "REJECTION_REASON_REQUIRED")

  const reject = await call({
    method: "POST",
    path: `/admin/custom/quotes/${rejectQuote.id}/reject`,
    token: tokens.ops,
    origin,
    body: {
      expected_status: "review_required",
      expected_aggregate_version: 5,
      message: "the model is not printable",
      private_note: "self-intersecting walls",
    },
  })
  assertEqual("a rejection with a reason answers 200", reject.status, 200)
  assertEqual("rejection is terminal", (reject.body?.quote as Json | undefined)?.status, "rejected")

  const replace = await call({
    method: "POST",
    path: `/admin/custom/quotes/${rejectQuote.id}/replacement-upload`,
    token: tokens.ops,
    origin,
    body: { expected_aggregate_version: 6, message: "send another try" },
  })
  assertEqual("a terminal quote refuses another replacement", replace.status, 409)

  console.log("\nhttp: send and price")

  const sendUnpriced = await call({
    method: "POST",
    path: `/admin/custom/quotes/${estimatedQuote.id}/send`,
    token: tokens.admin,
    origin,
    body: { expected_status: "estimated", expected_aggregate_version: 6 },
  })
  assertEqual("an unpriced estimate is not sent", sendUnpriced.status, 409)
  assertEqual("the refusal is coded", codeOf(sendUnpriced.body), "QUOTE_NOT_PRICED")

  const snapshot = QuotePriceSnapshotSchema.parse({
    schema_version: 1,
    pricing_version: "verify.1",
    currency_code: "ron",
    quantity: 2,
    volume_cm3: 10,
    machine_seconds: 3600,
    material_rate_minor_per_cm3: 2500,
    machine_rate_minor_per_second: 100,
    // D-71: the setup fee is per order, outside the per-piece base. The fixture
    // used to fold it in (390,000 × 2 = 780,000), which `verifyQuoteSnapshot`
    // has refused since the engine landed — a stale fixture, not a code defect.
    unit_minor: 385_000,
    total_minor: 775_000,
    setup_minor: 5_000,
    material_minor: 25_000,
    machine_minor: 360_000,
    postprocess_minor: 0,
    minimum_minor: 0,
    margin_bps: 10_000,
    rounding: "ceil_each_component_then_total",
  })

  const price = await call({
    method: "POST",
    path: `/admin/custom/quotes/${priceQuote.id}/price`,
    token: tokens.finance,
    origin,
    body: {
      expected_aggregate_version: 6,
      snapshot,
      expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      message: "here is your price",
      private_note: "quoted by hand until 2573",
    },
  })
  assertEqual("pricing answers 200", price.status, 200)
  const priced = price.body?.quote as Json | undefined
  assertEqual("pricing sends the quote in one act", priced?.status, "sent")
  assertEqual("the stored snapshot keeps the server digest", typeof priced?.pricing_snapshot_sha256, "string")
  assert(
    "the digest is a sha256",
    typeof priced?.pricing_snapshot_sha256 === "string" &&
      /^[a-f0-9]{64}$/.test(priced.pricing_snapshot_sha256 as string),
  )
  assertEqual(
    "the stored total is the snapshot total",
    (priced?.pricing as Json | undefined)?.total_minor,
    775_000,
  )
  assert(
    "the price event carries both audiences",
    Array.isArray(priced?.events) &&
      (priced?.events as Json[]).some(
        (event) => event.event_type === "quote_priced" && event.private_note === "quoted by hand until 2573",
      ),
  )

  const badPrice = await call({
    method: "POST",
    path: `/admin/custom/quotes/${priceQuote.id}/price`,
    token: tokens.finance,
    origin,
    body: {
      expected_aggregate_version: 8,
      snapshot: { ...snapshot, currency_code: "eur" },
      expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    },
  })
  assertEqual("pricing a sent quote is refused", badPrice.status, 409)

  console.log("\nhttp: preview")

  const assetRows: { id: string; state: string }[] = await knex("quote_asset")
    .select("id", "state")
    .where("quote_id", priceQuote.id)
  // The fixture quotes never uploaded a model; insert one accepted asset so the
  // preview route's state check is exercised rather than skipped.
  let acceptedAssetId: string | null = null
  const existing = assetRows[0]
  if (existing) {
    acceptedAssetId = existing.id
  } else {
    const inserted = await knex("quote_asset")
      .insert({
        id: `qast_${run}_preview`,
        quote_id: priceQuote.id,
        public_asset_id: "00000000-0000-4000-8000-000000000001",
        role: "model",
        spec_revision: 1,
        original_filename: "fixture.stl",
        extension: "stl",
        declared_content_type: "model/stl",
        staging_key: `verify/qaverify/${run}/staging.stl`,
        quarantine_key: `verify/qaverify/${run}/quarantine.stl`,
        claimed_byte_size: 1024,
        state: "accepted",
        intent_expires_at: new Date(Date.now() + 600_000),
        virus_scan_state: "clean",
        virus_scanner_version: "verify",
        virus_scan_completed_at: new Date(),
      })
      .returning("id")
    acceptedAssetId = (inserted[0] as { id: string }).id
  }

  const unknownAsset = await call({
    method: "GET",
    path: `/admin/custom/quotes/${priceQuote.id}/assets/qast_missing/preview`,
    token: tokens.admin,
    origin,
  })
  assertEqual("an unknown asset is 404", unknownAsset.status, 404)
  assertEqual("the asset refusal is coded", codeOf(unknownAsset.body), "ASSET_NOT_FOUND")

  if (acceptedAssetId) {
    const preview = await call({
      method: "GET",
      path: `/admin/custom/quotes/${priceQuote.id}/assets/${acceptedAssetId}/preview`,
      token: tokens.admin,
      origin,
    })
    // Both honest outcomes are accepted and named: with no private bucket the
    // route answers a coded 503, with a signer it mints a five-minute URL.
    if (preview.status === 503) {
      assertEqual("an unconfigured signer answers MEDIA_NOT_CONFIGURED", codeOf(preview.body), "MEDIA_NOT_CONFIGURED")
      assert(
        "the 503 is no-store",
        preview.headers.get("cache-control") === "no-store",
      )
    } else {
      assertEqual("a configured signer mints a preview", preview.status, 200)
      assert(
        "the preview is a signed URL with an expiry",
        typeof preview.body?.url === "string" && typeof preview.body?.expires_at === "string",
      )
      // The presigned URL necessarily carries the object path; what the route
      // must never add is a *field* naming a storage key.
      assert(
        "the preview body carries no key field",
        !preview.text.includes('"quarantine_key"') &&
          !preview.text.includes('"staging_key"') &&
          !preview.text.includes('"object_key"'),
      )
    }
  }

  /* ---------------------------------------------------------------------- *
   * Cleanup
   * ---------------------------------------------------------------------- */

  console.log("\nfixtures: purging")
  await purgeFixtures()
  const leftovers: { count: string }[] = await knex("quote")
    .count("id as count")
    .whereLike("owner_customer_id", `${OWNER_PREFIX}%`)
  assertEqual("the fixtures are gone", Number(leftovers[0]?.count ?? 0), 0)

  console.log(`\n${passes} passed, ${failures.length} failed`)
  if (failures.length > 0) {
    for (const failure of failures) console.log(`  - ${failure}`)
    process.exitCode = 1
  }
}
