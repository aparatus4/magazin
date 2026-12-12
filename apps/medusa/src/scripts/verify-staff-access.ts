import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, resolve } from "node:path"

import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"

import { STAFF_ROLES } from "@forma/contracts/commission"
import { COMMISSION_STATUSES, COMMISSION_TRANSITIONS } from "@forma/contracts/commission"

import { ADMIN_STATUSES, ADMIN_TRANSITIONS } from "../admin/lib/commission-state"

import {
  COMMISSION_ADMIN_BODY_PARSER_ROUTES,
  COMMISSION_ADMIN_ROLE_ROUTES,
  COMMISSION_ADMIN_ROUTE_MATCHER,
  QUOTE_ADMIN_ROLE_ROUTES,
  REVIEW_ADMIN_ROLE_ROUTES,
} from "../api/middlewares"
import { COMMISSIONS_MODULE } from "../modules/commissions"
import { STAFF_ACCESS_MODULE } from "../modules/staff-access"
import {
  STAFF_ROUTE_ROLES,
  hasAnyStaffRole,
  normaliseStaffRoles,
} from "../lib/staff-access/policy"
import { resolveMediaDownloadSigner } from "../lib/media/download-signer"

/* eslint-disable no-console */

/**
 * `pnpm --dir apps/medusa verify:staff-access` (needs `medusa develop` on :9000)
 *
 * Proves the §9.6 "Define and enforce staff roles" item and the Admin commission
 * API in three layers.
 *
 * Static: the role table and the matchers wired in `src/api/middlewares.ts`,
 * including the trailing-slash and upper-case path variants Express serves, plus
 * a scan that every Admin commission route re-derives the staff actor in its
 * handler (a matcher gap must fail closed, not open).
 *
 * Runtime: the staff-access module against Neon — idempotent grant, revoke,
 * history, role listing, unknown-role refusal, and the partial unique index that
 * makes "one active grant per user and role" true under a race.
 *
 * HTTP: real Admin users created through the same User + Auth modules `medusa
 * user` uses, logged in through `POST /auth/user/emailpass`, then the full route
 * matrix — 401 anonymous, 403 for a signed-in user with no role and for the wrong
 * role, 200/400/404/409/413 for the right ones, stale CAS refusals, Origin rules,
 * body caps and case-insensitive paths.
 *
 * Every fixture is prefixed `sverify` and purged at the start and the end.
 */

const EMAIL_PREFIX = "sverify-"
const OWNER_PREFIX = "cus_sverify"
const PASSWORD = "Sverify-1a2b3c4d"

type Json = Record<string, unknown>

interface HttpResult {
  status: number
  headers: Headers
  body: Json | null
  text: string
}

type FixtureUser = { id: string; email: string; password: string }

export default async function verifyStaffAccess({ container }: ExecArgs) {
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
    assert(
      name,
      Object.is(actual, expected),
      `expected ${String(expected)}, got ${String(actual)}`
    )
  }

  const codeOfError = (error: unknown): string => {
    const candidate = error as { code?: unknown; message?: unknown }
    if (typeof candidate?.code === "string" && candidate.code.length > 0) {
      return candidate.code
    }
    if (typeof candidate?.message === "string") return candidate.message
    return String(error)
  }

  const expectRefusal = async (
    name: string,
    run: () => Promise<unknown>,
    expected: string
  ) => {
    try {
      await run()
      fail(name, "the call resolved instead of refusing")
    } catch (error) {
      const code = codeOfError(error)
      assert(name, code === expected, `expected ${expected}, got ${code}`)
    }
  }

  const staffAccess = container.resolve(STAFF_ACCESS_MODULE) as any
  const commissions = container.resolve(COMMISSIONS_MODULE) as any
  const knex = container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as any

  const run = Date.now().toString(36)
  const fixtureUsers: FixtureUser[] = []

  /* ----------------------------------------------------------------------- *
   * Purge
   * ----------------------------------------------------------------------- */

  const purgeFixtures = async () => {
    const owners: { id: string }[] = await knex("commission")
      .select("id")
      .whereLike("owner_customer_id", `${OWNER_PREFIX}%`)
    const commissionIds = owners.map((row) => row.id)
    if (commissionIds.length > 0) {
      const chargeIds: string[] = (
        await knex("commission_charge")
          .select("id")
          .whereIn("commission_id", commissionIds)
      ).map((row: { id: string }) => row.id)
      if (chargeIds.length > 0) {
        await knex("commissions_commission_charge_payment_payment_collection")
          .whereIn("commission_charge_id", chargeIds)
          .del()
      }
      await knex("commissions_commission_cart_cart")
        .whereIn("commission_id", commissionIds)
        .del()
      await knex("commissions_commission_order_order")
        .whereIn("commission_id", commissionIds)
        .del()
      await knex("customer_customer_commissions_commission")
        .whereIn("commission_id", commissionIds)
        .del()
      await knex("commission_event").whereIn("commission_id", commissionIds).del()
      await knex("commission_asset").whereIn("commission_id", commissionIds).del()
      await knex("commission_charge").whereIn("commission_id", commissionIds).del()
      await knex("commission").whereIn("id", commissionIds).del()
    }

    const users: { id: string }[] = await knex("user")
      .select("id")
      .whereLike("email", `${EMAIL_PREFIX}%`)
    const userIds = users.map((row) => row.id)
    if (userIds.length > 0) {
      await knex("api_key").whereIn("created_by", userIds).del()
      await knex("staff_role_assignment").whereIn("user_id", userIds).del()
      // The auth identity points at the user through `app_metadata.user_id`; it is
      // not a FK, so it has to be resolved explicitly.
      await knex("auth_identity")
        .whereIn(knex.raw("app_metadata->>'user_id'"), userIds)
        .del()
      await knex("user").whereIn("id", userIds).del()
    }
  }

  console.log("fixtures: purging leftovers")
  await purgeFixtures()

  /* ----------------------------------------------------------------------- *
   * Static: route table and matchers
   * ----------------------------------------------------------------------- */

  console.log("\nstatic: role table")

  const SAMPLE_PATHS: Record<keyof typeof STAFF_ROUTE_ROLES, string[]> = {
    read: [
      "/admin/custom/commissions",
      "/admin/custom/commissions/com_1",
    ],
    assign: ["/admin/custom/commissions/com_1/assign"],
    transition: ["/admin/custom/commissions/com_1/transition"],
    price: ["/admin/custom/commissions/com_1/price"],
    proof: [
      "/admin/custom/commissions/com_1/proof",
      // The upload pair is the same authority as the send (§12 B-1).
      "/admin/custom/commissions/com_1/assets/upload-intents",
      "/admin/custom/commissions/com_1/assets/ast_1/finalize",
    ],
    checkout: ["/admin/custom/commissions/com_1/checkout/balance"],
    mismatch: ["/admin/custom/commissions/com_1/charges/chg_1/mismatch"],
    marketing: ["/admin/custom/commissions/com_1/assets/ast_1/marketing"],
    quoteRead: ["/admin/custom/quotes", "/admin/custom/quotes/quo_1"],
    quoteAssign: ["/admin/custom/quotes/quo_1/assign"],
    quoteReview: [
      "/admin/custom/quotes/quo_1/reject",
      "/admin/custom/quotes/quo_1/replacement-upload",
    ],
    quotePrice: [
      "/admin/custom/quotes/quo_1/approve",
      "/admin/custom/quotes/quo_1/send",
      "/admin/custom/quotes/quo_1/price",
    ],
    reviewRead: ["/admin/custom/reviews", "/admin/custom/reviews/rev_1"],
    reviewModerate: ["/admin/custom/reviews/rev_1/moderate"],
  }

  const ADMIN_ROLE_ROUTES = [
    ...COMMISSION_ADMIN_ROLE_ROUTES,
    ...QUOTE_ADMIN_ROLE_ROUTES,
    ...REVIEW_ADMIN_ROLE_ROUTES,
  ]

  for (const [action, samplePaths] of Object.entries(SAMPLE_PATHS) as Array<
    [keyof typeof STAFF_ROUTE_ROLES, string[]]
  >) {
    for (const sample of samplePaths) {
      // One action can own several routes (reject and replacement-upload are the
      // same authority), so the entry is resolved per sample path rather than
      // once per action.
      const entry = ADMIN_ROLE_ROUTES.find(
        (route) =>
          route.allowed === STAFF_ROUTE_ROLES[action] && route.matcher.test(sample)
      )
      if (!entry) {
        fail(`a role entry exists for ${action}`, `no matcher covers ${sample}`)
        continue
      }
      assert(`${action} matcher matches ${sample}`, entry.matcher.test(sample))
      assert(
        `${action} matcher matches the trailing-slash form`,
        entry.matcher.test(`${sample}/`)
      )
      assert(
        `${action} matcher matches the upper-case form`,
        entry.matcher.test(sample.toUpperCase())
      )
    }
  }

  assert(
    "the admin family matcher refuses a lookalike prefix",
    !COMMISSION_ADMIN_ROUTE_MATCHER.test("/admin/custom/commissionsXYZ")
  )
  assert(
    "every staff role appears in the read set",
    STAFF_ROLES.every((role) => STAFF_ROUTE_ROLES.read.includes(role))
  )
  assertEqual(
    "only finance and admin may price",
    STAFF_ROUTE_ROLES.price.join(","),
    "finance,admin"
  )
  assertEqual(
    "only artist and admin may send proofs",
    STAFF_ROUTE_ROLES.proof.join(","),
    "artist,admin"
  )
  assertEqual(
    "only ops and admin may assign",
    STAFF_ROUTE_ROLES.assign.join(","),
    "ops,admin"
  )

  console.log("\nstatic: the board's state mirror")
  assertEqual(
    "the board's status list matches the contract",
    ADMIN_STATUSES.join(","),
    COMMISSION_STATUSES.join(",")
  )
  assertEqual(
    "the board's transition table matches the contract",
    JSON.stringify(ADMIN_TRANSITIONS),
    JSON.stringify(COMMISSION_TRANSITIONS)
  )

  console.log("\nstatic: pure role decisions")
  assert(
    "an empty grant never authorizes",
    !hasAnyStaffRole([], STAFF_ROUTE_ROLES.price)
  )
  assert(
    "admin passes the pricing gate",
    hasAnyStaffRole(["admin"], STAFF_ROUTE_ROLES.price)
  )
  assert(
    "ops does not pass the pricing gate",
    !hasAnyStaffRole(["ops"], STAFF_ROUTE_ROLES.price)
  )
  assert(
    "artist does not pass the assignment gate",
    !hasAnyStaffRole(["artist"], STAFF_ROUTE_ROLES.assign)
  )
  assertEqual(
    "an unknown role is dropped, not passed through",
    normaliseStaffRoles(["root", "finance"], STAFF_ROLES).join(","),
    "finance"
  )

  console.log("\nstatic: body caps")
  const MUTATION_PATHS = [
    "/admin/custom/commissions/com_1/assign",
    "/admin/custom/commissions/com_1/transition",
    "/admin/custom/commissions/com_1/price",
    "/admin/custom/commissions/com_1/proof",
    "/admin/custom/commissions/com_1/checkout/balance",
    "/admin/custom/commissions/com_1/charges/chg_1/mismatch",
    "/admin/custom/commissions/com_1/assets/upload-intents",
    "/admin/custom/commissions/com_1/assets/ast_1/finalize",
  ]
  for (const path of MUTATION_PATHS) {
    const entry = COMMISSION_ADMIN_BODY_PARSER_ROUTES.find((route) =>
      route.matcher.test(path)
    )
    assert(`a body cap covers ${path}`, Boolean(entry))
    assert(
      `the cap for ${path} also covers the trailing-slash form`,
      Boolean(entry?.matcher.test(`${path}/`))
    )
    assert(
      `the cap for ${path} also covers the upper-case form`,
      Boolean(entry?.matcher.test(path.toUpperCase()))
    )
  }

  console.log("\nstatic: every admin route re-derives the actor")
  const routeDir = resolve(process.cwd(), "src/api/admin/custom/commissions")
  const routeFiles: string[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry)
      if (statSync(full).isDirectory()) walk(full)
      else if (entry === "route.ts") routeFiles.push(full)
    }
  }
  try {
    walk(routeDir)
  } catch {
    fail(
      "the admin commission routes are on disk",
      `not found under ${routeDir} (run this from apps/medusa)`
    )
  }
  assert("the admin route family has files", routeFiles.length >= 7, `found ${routeFiles.length}`)
  for (const file of routeFiles) {
    const source = readFileSync(file, "utf8")
    assert(
      `${file.replace(routeDir + "/", "")} calls requireStaffActor`,
      source.includes("requireStaffActor")
    )
  }

  /* ----------------------------------------------------------------------- *
   * Runtime: the module against Neon
   * ----------------------------------------------------------------------- */

  console.log("\nruntime: staff-access module")

  const adminUser = await createUser(container, `${EMAIL_PREFIX}${run}-admin@example.test`, fixtureUsers)
  const artistUser = await createUser(container, `${EMAIL_PREFIX}${run}-artist@example.test`, fixtureUsers)
  const financeUser = await createUser(container, `${EMAIL_PREFIX}${run}-finance@example.test`, fixtureUsers)
  const opsUser = await createUser(container, `${EMAIL_PREFIX}${run}-ops@example.test`, fixtureUsers)
  const plainUser = await createUser(container, `${EMAIL_PREFIX}${run}-plain@example.test`, fixtureUsers)

  const adminGrant = await staffAccess.grantRole({
    user_id: adminUser.id,
    role: "admin",
    granted_by: "verify:staff-access",
    reason: "matrix fixture",
  })
  const artistGrant = await staffAccess.grantRole({
    user_id: artistUser.id,
    role: "artist",
    granted_by: "verify:staff-access",
  })
  await staffAccess.grantRole({
    user_id: financeUser.id,
    role: "finance",
    granted_by: "verify:staff-access",
  })
  await staffAccess.grantRole({
    user_id: opsUser.id,
    role: "ops",
    granted_by: "verify:staff-access",
  })

  assert(
    "a grant is readable immediately",
    (await staffAccess.listActiveRoles(adminUser.id)).join(",") === "admin"
  )

  const repeat = await staffAccess.grantRole({
    user_id: adminUser.id,
    role: "admin",
    granted_by: "verify:staff-access",
  })
  assertEqual("re-granting the same role is idempotent", repeat.id, adminGrant.id)

  // The partial unique index aborts the loser's transaction, so the idempotent
  // re-read has to happen outside it. Two parallel grants must both resolve to
  // the winner's row rather than surfacing a driver error.
  const [raceA, raceB] = await Promise.all([
    staffAccess.grantRole({
      user_id: opsUser.id,
      role: "artist",
      granted_by: "verify:staff-access",
      reason: "race a",
    }),
    staffAccess.grantRole({
      user_id: opsUser.id,
      role: "artist",
      granted_by: "verify:staff-access",
      reason: "race b",
    }),
  ])
  assertEqual("two concurrent grants agree on one row", raceA.id, raceB.id)
  assertEqual(
    "the race leaves one active artist grant, not two",
    (await staffAccess.listActiveRoles(opsUser.id)).filter((role: string) => role === "artist")
      .length,
    1
  )
  await staffAccess.revokeRole({
    user_id: opsUser.id,
    role: "artist",
    revoked_by: "verify:staff-access",
    reason: "race cleanup",
  })

  await expectRefusal(
    "an unknown role is refused",
    () =>
      staffAccess.grantRole({
        user_id: adminUser.id,
        role: "root",
        granted_by: "verify:staff-access",
      }),
    "UNKNOWN_STAFF_ROLE"
  )

  await expectRefusal(
    "an empty user id is refused",
    () =>
      staffAccess.grantRole({
        user_id: "  ",
        role: "admin",
        granted_by: "verify:staff-access",
      }),
    "USER_ID_REQUIRED"
  )

  assertEqual(
    "a user with no grant has no roles",
    (await staffAccess.listActiveRoles(plainUser.id)).length,
    0
  )

  const grouped = await staffAccess.listRolesForUsers([
    adminUser.id,
    artistUser.id,
    plainUser.id,
  ])
  assertEqual("role grouping returns admin", grouped[adminUser.id].join(","), "admin")
  assertEqual("role grouping returns artist", grouped[artistUser.id].join(","), "artist")
  assertEqual("role grouping keeps an empty user empty", grouped[plainUser.id].length, 0)

  await staffAccess.revokeRole({
    user_id: artistUser.id,
    role: "artist",
    revoked_by: "verify:staff-access",
    reason: "revoke path",
  })
  assertEqual(
    "a revoked role disappears from the active set",
    (await staffAccess.listActiveRoles(artistUser.id)).length,
    0
  )
  const history = await staffAccess.listAssignments({
    user_id: artistUser.id,
    include_revoked: true,
  })
  assertEqual("the revoked grant stays in the history", history.count, 1)
  assert(
    "the history row carries the revocation",
    Boolean(history.assignments[0].revoked_at) &&
      history.assignments[0].revoke_reason === "revoke path"
  )
  await expectRefusal(
    "revoking twice is a 404, not a silent no-op",
    () =>
      staffAccess.revokeRole({
        user_id: artistUser.id,
        role: "artist",
        revoked_by: "verify:staff-access",
      }),
    "ROLE_NOT_ASSIGNED"
  )

  // Re-grant for the HTTP matrix.
  await staffAccess.grantRole({
    user_id: artistUser.id,
    role: "artist",
    granted_by: "verify:staff-access",
  })
  assertEqual(
    "the re-granted role is active again",
    (await staffAccess.listActiveRoles(artistUser.id)).join(","),
    "artist"
  )

  // The partial unique index is the real guarantee under a race; a direct insert
  // proves it exists rather than trusting the service's read-then-create.
  let duplicateRefused = false
  try {
    await knex("staff_role_assignment").insert({
      id: `srole_${run}_dup`,
      user_id: adminUser.id,
      role: "admin",
      granted_by: "verify:staff-access",
      grant_reason: "duplicate",
      granted_at: new Date(),
    })
  } catch (error) {
    duplicateRefused = (error as { code?: string }).code === "23505"
  }
  assert("the active-role partial unique index refuses a duplicate", duplicateRefused)

  /* ----------------------------------------------------------------------- *
   * HTTP matrix
   * ----------------------------------------------------------------------- */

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
      `No server at ${baseUrl}. Start one with \`pnpm --dir apps/medusa dev\` (or set MEDUSA_VERIFY_URL) — the Admin matrix runs over real HTTP.`
    )
  }

  const login = async (user: FixtureUser): Promise<string> => {
    const response = await fetch(`${baseUrl}/auth/user/emailpass`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: user.email, password: user.password }),
    })
    const text = await response.text()
    if (response.status !== 200) {
      throw new Error(`login for ${user.email} answered ${response.status}: ${text}`)
    }
    const parsed = JSON.parse(text) as { token?: string }
    if (!parsed.token) throw new Error(`login for ${user.email} returned no token`)
    return parsed.token
  }

  const tokens = {
    admin: await login(adminUser),
    artist: await login(artistUser),
    finance: await login(financeUser),
    ops: await login(opsUser),
    plain: await login(plainUser),
  }

  // A secret API key authenticates as the key, not the user: Medusa sets
  // `actor_type: "api-key"` and the key id as the actor. The guard has to
  // resolve the key's creator before it can read a role, so the matrix proves
  // both halves — the creator's roles authorize the call, and the event names
  // the creator rather than the key.
  const apiKeyService = container.resolve(Modules.API_KEY) as any
  const [adminKey] = await apiKeyService.createApiKeys([
    { title: `${EMAIL_PREFIX}${run} admin key`, type: "secret", created_by: adminUser.id },
  ])
  const [plainKey] = await apiKeyService.createApiKeys([
    { title: `${EMAIL_PREFIX}${run} plain key`, type: "secret", created_by: plainUser.id },
  ])
  const basic = (token: string) => `Basic ${Buffer.from(`${token}:`).toString("base64")}`

  const call = async (input: {
    method: string
    path: string
    token?: string
    /** Full Authorization value, for the `Basic <secret key>` shape. */
    authHeader?: string
    origin?: string | null
    body?: unknown
    rawBody?: string
  }): Promise<HttpResult> => {
    const headers: Record<string, string> = { "content-type": "application/json" }
    if (input.authHeader) headers.authorization = input.authHeader
    else if (input.token) headers.authorization = `Bearer ${input.token}`
    if (input.origin !== undefined && input.origin !== null) headers.origin = input.origin

    const response = await fetch(`${baseUrl}${input.path}`, {
      method: input.method,
      headers,
      body:
        input.rawBody ??
        (input.body === undefined ? undefined : JSON.stringify(input.body)),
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

  const owner = `${OWNER_PREFIX}_${run}`
  const commission = await commissions.createCommission({
    owner_customer_id: owner,
    subject_type: "portrait-bust",
    style_key: "classic",
    size_key: "medium",
    finish_key: "matte",
    consent_version: "v1",
    actor: { kind: "customer", id: owner, roles: [] },
  })

  const path = (suffix = "") => `/admin/custom/commissions/${commission.id}${suffix}`

  /**
   * One private asset row, inserted directly.
   *
   * The upload pipeline is proven elsewhere (`verify:commissions`); what the
   * preview route needs is a row in a chosen state, and going through the
   * intent/finalize workflows just to reach `available` would re-test them.
   */
  const insertAsset = async (commissionId: string, state: string, suffix: string) => {
    const id = `cast_${run}_${suffix}`
    await knex("commission_asset").insert({
      id,
      commission_id: commissionId,
      public_asset_id: `pub_${run}_${suffix}`,
      role: "proof",
      staging_key: `v1/commissions/${owner}/${suffix}-staging.jpg`,
      quarantine_key: `v1/commissions/${owner}/${suffix}.jpg`,
      display_filename: `proof-${suffix}.jpg`,
      content_type: "image/jpeg",
      claimed_byte_size: 1024,
      byte_size: 1024,
      state,
      virus_scan_state: "clean",
      finalize_attempt_count: 1,
      sign_count: 1,
    })
    return id
  }

  try {
    // 1. Identity first.
    const anonymous = await call({ method: "GET", path: "/admin/custom/commissions" })
    assertEqual("anonymous list is 401", anonymous.status, 401)

    const anonymousUpper = await call({
      method: "GET",
      path: "/ADMIN/CUSTOM/COMMISSIONS",
    })
    assertEqual("anonymous upper-case path is 401 (matcher is caseless)", anonymousUpper.status, 401)

    const anonymousNested = await call({ method: "GET", path: path() })
    assertEqual("anonymous detail is 401", anonymousNested.status, 401)

    // 2. A signed-in user with no role has no authority.
    const noRole = await call({
      method: "GET",
      path: "/admin/custom/commissions",
      token: tokens.plain,
    })
    assertEqual("a user with no staff role is 403", noRole.status, 403)
    assertEqual("the refusal says FORBIDDEN_ROLE", codeOf(noRole), "FORBIDDEN_ROLE")

    const keyList = await call({
      method: "GET",
      path: "/admin/custom/commissions?limit=1",
      authHeader: basic(adminKey.token),
    })
    assertEqual("a secret API key acts as its creator and may read", keyList.status, 200)

    const plainKeyList = await call({
      method: "GET",
      path: "/admin/custom/commissions?limit=1",
      authHeader: basic(plainKey.token),
    })
    assertEqual("a key whose creator has no role is 403", plainKeyList.status, 403)

    // 3. Reads.
    const list = await call({
      method: "GET",
      path: "/admin/custom/commissions?limit=5",
      token: tokens.artist,
    })
    assertEqual("an artist may read the queue", list.status, 200)
    assert(
      "the list carries bounded rows and a count",
      Array.isArray(list.body?.commissions) && typeof list.body?.count === "number"
    )
    const filtered = await call({
      method: "GET",
      path: "/admin/custom/commissions?status=brief_received&limit=100",
      token: tokens.artist,
    })
    const filteredRows = (filtered.body?.commissions ?? []) as Array<{ status?: string }>
    assert(
      "the status filter is applied",
      filtered.status === 200 && filteredRows.every((row) => row.status === "brief_received")
    )
    const badQuery = await call({
      method: "GET",
      path: "/admin/custom/commissions?status=made_up",
      token: tokens.artist,
    })
    assertEqual("an unknown status filter is a 400", badQuery.status, 400)

    const detail = await call({ method: "GET", path: path(), token: tokens.finance })
    assertEqual("detail is 200 for a finance user", detail.status, 200)
    assertEqual("detail returns the fixture", (detail.body?.commission as Json)?.id, commission.id)
    assert(
      "detail never leaks a storage key or a credential",
      !/object_key|staging_key|quarantine_key|client_secret/.test(detail.text),
      "the Admin DTO carried a private field"
    )
    const missing = await call({
      method: "GET",
      path: "/admin/custom/commissions/com_missing",
      token: tokens.admin,
    })
    assertEqual("a missing commission is 404", missing.status, 404)
    assertEqual("the missing row is coded", codeOf(missing), "COMMISSION_NOT_FOUND")

    // 4. Assignment.
    const notEligible = await call({
      method: "POST",
      path: path("/assign"),
      token: tokens.ops,
      body: { assigned_user_id: plainUser.id, expected_aggregate_version: 1 },
    })
    assertEqual("assigning a user with no artist role is 400", notEligible.status, 400)
    assertEqual("the refusal is coded", codeOf(notEligible), "ASSIGNEE_NOT_ELIGIBLE")

    const artistWrongRole = await call({
      method: "POST",
      path: path("/assign"),
      token: tokens.artist,
      body: { assigned_user_id: artistUser.id, expected_aggregate_version: 1 },
    })
    assertEqual("an artist may not assign", artistWrongRole.status, 403)
    assertEqual("the route-level refusal is coded", codeOf(artistWrongRole), "FORBIDDEN_ROLE")

    const assigned = await call({
      method: "POST",
      path: path("/assign"),
      token: tokens.ops,
      body: {
        assigned_user_id: artistUser.id,
        expected_aggregate_version: 1,
        private_note: "matrix fixture",
      },
    })
    assertEqual("ops may assign", assigned.status, 200)
    const assignedCommission = assigned.body?.commission as Json | undefined
    assertEqual("the assignment is stored", assignedCommission?.assigned_user_id, artistUser.id)
    assertEqual("assignment bumps the aggregate version", assignedCommission?.aggregate_version, 2)
    const assignmentEvent = (
      (assignedCommission?.events ?? []) as Array<{ event_type?: string; private_note?: string }>
    ).find((event) => event.event_type === "assignment:assigned")
    assert(
      "the assignment appends an audited event with its reason",
      Boolean(assignmentEvent) && assignmentEvent?.private_note === "matrix fixture"
    )

    const filteredByAssignee = await call({
      method: "GET",
      path: `/admin/custom/commissions?assigned_user_id=${artistUser.id}`,
      token: tokens.artist,
    })
    const assigneeRows = (filteredByAssignee.body?.commissions ?? []) as Array<{ id?: string }>
    assert(
      "the assignee filter finds the commission",
      filteredByAssignee.status === 200 && assigneeRows.some((row) => row.id === commission.id)
    )

    const repeatAssign = await call({
      method: "POST",
      path: path("/assign"),
      token: tokens.admin,
      body: { assigned_user_id: artistUser.id, expected_aggregate_version: 2 },
    })
    assertEqual("a repeat assignment is a 200 no-op", repeatAssign.status, 200)
    assertEqual(
      "a no-op does not bump the version",
      (repeatAssign.body?.commission as Json)?.aggregate_version,
      2
    )

    const staleAssign = await call({
      method: "POST",
      path: path("/assign"),
      token: tokens.admin,
      body: { assigned_user_id: artistUser.id, expected_aggregate_version: 1 },
    })
    assertEqual("a stale assignment is 409", staleAssign.status, 409)
    assertEqual("the stale refusal is coded", codeOf(staleAssign), "STALE_STATE")

    // 5. Price.
    const artistPrice = await call({
      method: "POST",
      path: path("/price"),
      token: tokens.artist,
      body: {
        expected_aggregate_version: 2,
        snapshot: {
          schema_version: 1,
          pricing_version: "matrix-v1",
          currency_code: "ron",
          total_minor: 100000,
          deposit_minor: 30000,
          balance_minor: 70000,
        },
      },
    })
    assertEqual("an artist may not price", artistPrice.status, 403)

    const price = await call({
      method: "POST",
      path: path("/price"),
      token: tokens.finance,
      body: {
        expected_aggregate_version: 2,
        snapshot: {
          schema_version: 1,
          pricing_version: "matrix-v1",
          currency_code: "ron",
          total_minor: 100000,
          deposit_minor: 30000,
          balance_minor: 70000,
        },
      },
    })
    assertEqual("finance may price", price.status, 200)
    const priced = price.body?.commission as Json | undefined
    assertEqual("pricing bumps the version", priced?.aggregate_version, 3)
    assertEqual("the total is stored", priced?.total_minor, 100000)

    const badSplit = await call({
      method: "POST",
      path: path("/price"),
      token: tokens.finance,
      body: {
        expected_aggregate_version: 3,
        snapshot: {
          schema_version: 1,
          pricing_version: "matrix-v1",
          currency_code: "ron",
          total_minor: 100000,
          deposit_minor: 30000,
          balance_minor: 60000,
        },
      },
    })
    assertEqual("a split that does not add up is 400", badSplit.status, 400)

    const stalePrice = await call({
      method: "POST",
      path: path("/price"),
      token: tokens.finance,
      body: {
        expected_aggregate_version: 2,
        snapshot: {
          schema_version: 1,
          pricing_version: "matrix-v1",
          currency_code: "ron",
          total_minor: 50000,
          deposit_minor: 20000,
          balance_minor: 30000,
        },
      },
    })
    assertEqual("a stale price is 409", stalePrice.status, 409)

    // 6. Transitions: the table, not the route, decides the role.
    const artistTriage = await call({
      method: "POST",
      path: path("/transition"),
      token: tokens.artist,
      body: {
        expected_status: "brief_received",
        expected_aggregate_version: 3,
        to_status: "review",
        customer_message: "Your brief is in review",
      },
    })
    assertEqual("artist may triage a brief", artistTriage.status, 200)
    assertEqual("the row moved to review", (artistTriage.body?.commission as Json)?.status, "review")
    const triageEvent = (
      ((artistTriage.body?.commission as Json)?.events ?? []) as Array<{
        event_type?: string
        public_message?: string | null
        private_note?: string | null
      }>
    ).find((event) => event.event_type === "status:review")
    assertEqual(
      "a customer message reaches the public field",
      triageEvent?.public_message,
      "Your brief is in review"
    )

    const artistQuote = await call({
      method: "POST",
      path: path("/transition"),
      token: tokens.artist,
      body: {
        expected_status: "review",
        expected_aggregate_version: 4,
        to_status: "quote_sent",
      },
    })
    assertEqual("artist may not send a quote", artistQuote.status, 400)
    assertEqual("the edge refusal is coded", codeOf(artistQuote), "FORBIDDEN_ROLE")

    const financeQuote = await call({
      method: "POST",
      path: path("/transition"),
      token: tokens.finance,
      body: {
        expected_status: "review",
        expected_aggregate_version: 4,
        to_status: "quote_sent",
        private_note: "internal: deposit call booked for Tuesday",
      },
    })
    assertEqual("finance may send a quote", financeQuote.status, 200)
    assertEqual("the row moved to quote_sent", (financeQuote.body?.commission as Json)?.status, "quote_sent")
    const quoteEvent = (
      ((financeQuote.body?.commission as Json)?.events ?? []) as Array<{
        event_type?: string
        public_message?: string | null
        private_note?: string | null
      }>
    ).find((event) => event.event_type === "status:quote_sent")
    assertEqual(
      "a staff note stays out of the customer field",
      quoteEvent?.private_note,
      "internal: deposit call booked for Tuesday"
    )
    assertEqual("the public field is empty for a staff-only note", quoteEvent?.public_message, null)

    const staleTransition = await call({
      method: "POST",
      path: path("/transition"),
      token: tokens.admin,
      body: {
        expected_status: "quote_sent",
        expected_aggregate_version: 4,
        to_status: "review",
      },
    })
    assertEqual("a stale transition is 409", staleTransition.status, 409)

    const bodyInjection = await call({
      method: "POST",
      path: path("/transition"),
      token: tokens.admin,
      body: { status: "shipped" },
    })
    assertEqual("a browser-owned status in the body is 400", bodyInjection.status, 400)
    assert(
      "the 400 names the refused key",
      typeof bodyInjection.body?.message === "string" &&
        bodyInjection.body.message.includes("status"),
      String(bodyInjection.body?.message)
    )

    const plainTransition = await call({
      method: "POST",
      path: path("/transition"),
      token: tokens.plain,
      body: {
        expected_status: "quote_sent",
        expected_aggregate_version: 5,
        to_status: "review",
      },
    })
    assertEqual("a user with no role cannot transition", plainTransition.status, 403)

    // 6b. The staff proof upload (§12 B-1): the door the board was missing.
    //
    // The happy path needs private storage (a presigned PUT and a finalize that
    // measures bytes), which `verify:commissions` covers in-process. What this
    // matrix owns is who may knock at all: the same authority as sending a proof,
    // no anonymous call, and a body that tries to name the role is a 400.
    const uploadPath = path("/assets/upload-intents")
    const uploadBody = {
      content_type: "image/png",
      display_filename: "proof-verify.png",
      claimed_byte_size: 2048,
    }

    const anonymousUpload = await call({ method: "POST", path: uploadPath, body: uploadBody })
    assertEqual("an anonymous proof upload is refused", anonymousUpload.status, 401)

    const opsUpload = await call({
      method: "POST",
      path: uploadPath,
      token: tokens.ops,
      body: uploadBody,
    })
    assertEqual("ops may not upload a proof", opsUpload.status, 403)

    const financeUpload = await call({
      method: "POST",
      path: uploadPath,
      token: tokens.finance,
      body: uploadBody,
    })
    assertEqual("finance may not upload a proof", financeUpload.status, 403)

    const roleInBody = await call({
      method: "POST",
      path: uploadPath,
      token: tokens.artist,
      body: { ...uploadBody, role: "source_photo" },
    })
    assertEqual("the upload route refuses a body that names a role", roleInBody.status, 400)
    assert(
      "the 400 names role",
      typeof roleInBody.body?.message === "string" && roleInBody.body.message.includes("role"),
      String(roleInBody.body?.message)
    )

    const anonymousFinalize = await call({
      method: "POST",
      path: path("/assets/asset_missing/finalize"),
      body: { claimed_byte_size: 1024 },
    })
    assertEqual("an anonymous proof finalize is refused", anonymousFinalize.status, 401)

    // 7. Proof, mismatch and checkout guards.
    const financeProof = await call({
      method: "POST",
      path: path("/proof"),
      token: tokens.finance,
      body: {
        expected_status: "sculpting",
        expected_aggregate_version: 5,
        asset_id: "asset_missing",
      },
    })
    assertEqual("finance may not send a proof", financeProof.status, 403)

    const proofFromChanges = await call({
      method: "POST",
      path: path("/proof"),
      token: tokens.artist,
      body: {
        expected_status: "changes_requested",
        expected_aggregate_version: 5,
        asset_id: "asset_missing",
      },
    })
    assertEqual(
      "a proof cannot be sent straight from changes_requested",
      proofFromChanges.status,
      400
    )

    const artistProof = await call({
      method: "POST",
      path: path("/proof"),
      token: tokens.artist,
      body: {
        expected_status: "sculpting",
        expected_aggregate_version: 5,
        asset_id: "asset_missing",
      },
    })
    // The role guard passed (no 403) and the service answered its own lifecycle
    // refusal, which is what proves the route handed a real staff actor through.
    assertEqual("an artist's proof attempt reaches the lifecycle check", artistProof.status, 409)
    assertEqual("the lifecycle refusal is coded", codeOf(artistProof), "STALE_STATUS")

    const artistMismatch = await call({
      method: "POST",
      path: path("/charges/chg_missing/mismatch"),
      token: tokens.artist,
      body: {},
    })
    assertEqual("an artist may not resolve a mismatch", artistMismatch.status, 403)

    const financeMismatch = await call({
      method: "POST",
      path: path("/charges/chg_missing/mismatch"),
      token: tokens.finance,
      body: {},
    })
    assertEqual("a missing charge is 404", financeMismatch.status, 404)
    assertEqual("the charge refusal is coded", codeOf(financeMismatch), "CHARGE_NOT_FOUND")

    const artistBalance = await call({
      method: "POST",
      path: path("/checkout/balance"),
      token: tokens.artist,
      body: {},
    })
    assertEqual("an artist may not open the balance checkout", artistBalance.status, 403)

    const earlyBalance = await call({
      method: "POST",
      path: path("/checkout/balance"),
      token: tokens.finance,
      body: {},
    })
    assertEqual("a balance checkout before balance_pending is 409", earlyBalance.status, 409)
    assertEqual("the early refusal is coded", codeOf(earlyBalance), "BALANCE_NOT_PAYABLE")

    const ownedCheckoutBody = await call({
      method: "POST",
      path: path("/checkout/balance"),
      token: tokens.finance,
      body: { amount_minor: 1 },
    })
    assertEqual("the checkout body admits nothing", ownedCheckoutBody.status, 400)

    // 8. Path variants, body caps and Origin.
    const trailingSlash = await call({
      method: "POST",
      path: `${path("/assign")}/`,
      token: tokens.admin,
      body: {},
    })
    assertEqual("a trailing-slash mutation reaches the handler", trailingSlash.status, 400)

    const upperCaseMutation = await call({
      method: "POST",
      path: path("/transition").toUpperCase(),
      token: tokens.admin,
      body: {},
    })
    assertEqual("an upper-case mutation reaches the handler", upperCaseMutation.status, 400)

    const oversize = await call({
      method: "POST",
      path: path("/assign"),
      token: tokens.admin,
      rawBody: JSON.stringify({ padding: "x".repeat(20 * 1024) }),
    })
    assertEqual("an oversized body is 413", oversize.status, 413)

    const foreignOrigin = await call({
      method: "POST",
      path: path("/assign"),
      token: tokens.admin,
      origin: "https://evil.example",
      body: { assigned_user_id: null, expected_aggregate_version: 5 },
    })
    assertEqual("a foreign Origin is refused", foreignOrigin.status, 403)
    assertEqual("the origin refusal is coded", codeOf(foreignOrigin), "ORIGIN_NOT_ALLOWED")

    if (adminCors.length > 0) {
      const allowedOrigin = await call({
        method: "POST",
        path: path("/assign"),
        token: tokens.admin,
        origin: adminCors[0],
        body: {
          assigned_user_id: null,
          expected_aggregate_version: 5,
          private_note: "unassign via the allowlisted admin origin",
        },
      })
      assertEqual("the allowlisted admin Origin is accepted", allowedOrigin.status, 200)
      assertEqual(
        "the assignment is cleared",
        (allowedOrigin.body?.commission as Json)?.assigned_user_id,
        null
      )
    } else {
      const unassign = await call({
        method: "POST",
        path: path("/assign"),
        token: tokens.admin,
        body: { assigned_user_id: null, expected_aggregate_version: 5 },
      })
      assertEqual("admin may clear an assignment", unassign.status, 200)
    }

    // 9. A key-driven mutation is attributed to the key's creator.
    const viaKey = await call({
      method: "POST",
      path: path("/assign"),
      authHeader: basic(adminKey.token),
      body: {
        assigned_user_id: artistUser.id,
        expected_aggregate_version: 6,
        private_note: "assigned by automation",
      },
    })
    assertEqual("an API key may mutate as its creator", viaKey.status, 200)
    const keyEvent = (
      ((viaKey.body?.commission as Json)?.events ?? []) as Array<{
        event_type?: string
        private_note?: string | null
        actor_id?: string | null
      }>
    ).find(
      (event) =>
        event.event_type === "assignment:assigned" &&
        event.private_note === "assigned by automation"
    )
    assertEqual(
      "the event names the creator, not the key",
      keyEvent?.actor_id,
      adminUser.id
    )

    const keyUnassign = await call({
      method: "POST",
      path: path("/assign"),
      authHeader: basic(adminKey.token),
      body: { assigned_user_id: null, expected_aggregate_version: 7 },
    })
    assertEqual("the key can clear the assignment too", keyUnassign.status, 200)

    // 10. The staff directory the board reads for its artist picker.
    const staffAnonymous = await call({ method: "GET", path: "/admin/custom/staff" })
    assertEqual("anonymous staff directory is 401", staffAnonymous.status, 401)

    const staffNoRole = await call({
      method: "GET",
      path: "/admin/custom/staff",
      token: tokens.plain,
    })
    assertEqual(
      "a signed-in user with no staff role cannot read the directory",
      staffNoRole.status,
      403
    )

    const staffDirectory = await call({
      method: "GET",
      path: "/admin/custom/staff",
      token: tokens.admin,
    })
    assertEqual("admin may read the staff directory", staffDirectory.status, 200)

    const viewer = staffDirectory.body?.viewer as Json | undefined
    assertEqual("the directory names the viewer", viewer?.id, adminUser.id)
    assert(
      "the viewer's roles come from the guard, not a parameter",
      ((viewer?.roles ?? []) as string[]).includes("admin")
    )

    type DirectoryRow = { id?: string; email?: string | null; roles?: string[] }
    const directoryRows = (staffDirectory.body?.staff ?? []) as DirectoryRow[]
    const artistDirectoryRow = directoryRows.find((row) => row.id === artistUser.id)
    assertEqual(
      "the fixture artist carries exactly the artist role",
      (artistDirectoryRow?.roles ?? []).join(","),
      "artist"
    )
    const plainDirectoryRow = directoryRows.find((row) => row.id === plainUser.id)
    assert(
      "a user with no grant appears with an empty role list",
      Array.isArray(plainDirectoryRow?.roles) && plainDirectoryRow?.roles.length === 0
    )
    assert(
      "the directory carries no credential-shaped field",
      directoryRows.every(
        (row) => !Object.prototype.hasOwnProperty.call(row, "password") &&
          !Object.prototype.hasOwnProperty.call(row, "token")
      )
    )

    const artistOnly = await call({
      method: "GET",
      path: "/admin/custom/staff?role=artist",
      token: tokens.admin,
    })
    const artistOnlyRows = (artistOnly.body?.staff ?? []) as DirectoryRow[]
    assert(
      "the artist filter is honoured on every row",
      artistOnlyRows.every((row) => (row.roles ?? []).includes("artist"))
    )
    assert(
      "the artist filter includes the fixture artist",
      artistOnlyRows.some((row) => row.id === artistUser.id)
    )
    assert(
      "the artist filter drops a user with no role",
      !artistOnlyRows.some((row) => row.id === plainUser.id)
    )

    const unknownRoleFilter = await call({
      method: "GET",
      path: "/admin/custom/staff?role=root",
      token: tokens.admin,
    })
    assertEqual("an unknown role filter is a 400", unknownRoleFilter.status, 400)
    assertEqual(
      "the role filter refusal is coded",
      codeOf(unknownRoleFilter),
      "UNKNOWN_STAFF_ROLE"
    )

    const staffUpper = await call({
      method: "GET",
      path: "/ADMIN/CUSTOM/STAFF",
      token: tokens.admin,
    })
    assertEqual("the directory matcher is case-insensitive", staffUpper.status, 200)

    // 11. Asset preview: authority, existence, state, then configuration.
    const quarantinedAssetId = await insertAsset(commission.id, "quarantined", "quarantined")
    const availableAssetId = await insertAsset(commission.id, "available", "available")
    const foreignOwner = `${OWNER_PREFIX}_${run}_other`
    const foreignCommission = await commissions.createCommission({
      owner_customer_id: foreignOwner,
      subject_type: "portrait-bust",
      style_key: "classic",
      size_key: "medium",
      finish_key: "matte",
      consent_version: "v1",
      actor: { kind: "customer", id: foreignOwner, roles: [] },
    })
    const foreignAssetId = await insertAsset(foreignCommission.id, "available", "foreign")
    const previewPath = (commissionId: string, assetId: string) =>
      `/admin/custom/commissions/${commissionId}/assets/${assetId}/preview`

    const previewAnonymous = await call({
      method: "GET",
      path: previewPath(commission.id, availableAssetId),
    })
    assertEqual("anonymous preview is 401", previewAnonymous.status, 401)

    const previewNoRole = await call({
      method: "GET",
      path: previewPath(commission.id, availableAssetId),
      token: tokens.plain,
    })
    assertEqual("a user with no staff role cannot preview", previewNoRole.status, 403)

    const previewMissing = await call({
      method: "GET",
      path: previewPath(commission.id, `ast_missing_${run}`),
      token: tokens.admin,
    })
    assertEqual("an unknown asset is 404", previewMissing.status, 404)
    assertEqual("the unknown asset refusal is coded", codeOf(previewMissing), "ASSET_NOT_FOUND")

    const previewForeign = await call({
      method: "GET",
      path: previewPath(commission.id, foreignAssetId),
      token: tokens.admin,
    })
    assertEqual(
      "an asset from another commission is the same 404",
      previewForeign.status,
      previewMissing.status
    )
    assertEqual(
      "a foreign asset is byte-identical to a missing one",
      previewForeign.text,
      previewMissing.text
    )

    const previewQuarantined = await call({
      method: "GET",
      path: previewPath(commission.id, quarantinedAssetId),
      token: tokens.admin,
    })
    assertEqual("an unscanned asset is a 409", previewQuarantined.status, 409)
    assertEqual(
      "the state refusal is coded",
      codeOf(previewQuarantined),
      "ASSET_NOT_AVAILABLE"
    )

    const previewMaybeConfigured = await call({
      method: "GET",
      path: previewPath(commission.id, availableAssetId),
      token: tokens.admin,
    })
    /*
     * This checkout has two honest states. With placeholder R2 variables the
     * route must fail closed; with a provisioned download signer (the local
     * dev-storage stand-in in DEV-STORAGE.md) it must answer a short-lived
     * signed URL instead. Assert whichever state the environment is in, so a
     * configured gateway does not turn a correct refusal test red — and so an
     * unconfigured deployment still cannot quietly start signing.
     */
    const signerConfigured = resolveMediaDownloadSigner(container) !== null
    if (signerConfigured) {
      assertEqual(
        "a provisioned download signer previews the asset (200)",
        previewMaybeConfigured.status,
        200
      )
      const signedPreview = (previewMaybeConfigured.body ?? {}) as {
        url?: unknown
        expires_at?: unknown
      }
      assert(
        "the preview carries a signed URL with an expiry",
        typeof signedPreview.url === "string" &&
          signedPreview.url.includes("X-Amz-Signature") &&
          typeof signedPreview.expires_at === "string"
      )
    } else {
      assertEqual(
        "with no download signer provisioned the preview fails closed (503)",
        previewMaybeConfigured.status,
        503
      )
      assertEqual(
        "the unconfigured preview is coded",
        codeOf(previewMaybeConfigured),
        "MEDIA_NOT_CONFIGURED"
      )
      assert(
        "no URL or object key leaves the route when unconfigured",
        !previewMaybeConfigured.text.includes("X-Amz-Signature") &&
          !previewMaybeConfigured.text.includes("v1/commissions")
      )
    }
    assertEqual(
      "the preview answer is never cached",
      previewMaybeConfigured.headers.get("cache-control"),
      "no-store"
    )

    // 12. The detail projection now carries the linked commerce ids.
    const linkedDetail = await call({ method: "GET", path: path(), token: tokens.admin })
    assertEqual("admin may read the detail", linkedDetail.status, 200)
    const detailCommission = linkedDetail.body?.commission as Json | undefined
    assert(
      "the detail carries order_ids as an array",
      Array.isArray(detailCommission?.order_ids)
    )
    assert(
      "the detail carries cart_ids as an array",
      Array.isArray(detailCommission?.cart_ids)
    )
    assert(
      "the detail still hides object keys",
      !linkedDetail.text.includes("quarantine_key") &&
        !linkedDetail.text.includes("v1/commissions/")
    )
  } finally {
    await purgeFixtures()
  }

  /* ----------------------------------------------------------------------- *
   * Summary
   * ----------------------------------------------------------------------- */

  const status = failures.length === 0 ? "PASS" : "FAIL"
  console.log(
    `\n${status}: ${passes} passed, ${failures.length} failed (runtime + HTTP matrix)`
  )
  if (failures.length > 0) {
    for (const failure of failures) console.log(`  - ${failure}`)
    throw new Error(`verify:staff-access found ${failures.length} problem(s)`)
  }
  console.log("verify:staff-access OK")
}

/**
 * Create a real Admin user the same way `medusa user` does: the User module row,
 * then an emailpass auth identity pointing at it. Only a real login can produce
 * the bearer token the Admin routes verify.
 */
async function createUser(
  container: ExecArgs["container"],
  email: string,
  sink: FixtureUser[]
): Promise<FixtureUser> {
  const userService = container.resolve(Modules.USER) as any
  const authService = container.resolve(Modules.AUTH) as any

  const [user] = await userService.createUsers([{ email }])
  const { authIdentity, error } = await authService.register("emailpass", {
    body: { email, password: PASSWORD },
  })
  if (error || !authIdentity) {
    throw new Error(`could not register ${email}: ${error ?? "no identity"}`)
  }
  await authService.updateAuthIdentities({
    id: authIdentity.id,
    app_metadata: { user_id: user.id },
  })

  const fixture: FixtureUser = { id: user.id, email, password: PASSWORD }
  sink.push(fixture)
  return fixture
}
