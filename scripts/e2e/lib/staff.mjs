/**
 * The staff fixture for the browser journeys (PLAN.md §12 B-3).
 *
 * Journey 2 can only reach `deposit_pending` through
 * `POST /admin/custom/commissions/:id/price`, and that route is staff-only. Medusa
 * deliberately has no HTTP door for creating the *first* Admin user — it is CLI
 * only (§8.7.3 G12, D-29) — and the role grant is operator-run for the same
 * reason, so this fixture shells out to those two commands exactly once and then
 * talks HTTP like any other staff client.
 *
 * It is idempotent: sign in, ask the API whether the session actually holds the
 * authority the journey needs, and only create/grant when it does not. The probe
 * is the price route itself with an empty body — an unauthorised role is answered
 * `403` before the body is ever looked at, an authorised one answers `400`
 * (`invalid_data`), which is the cheapest staff-only route in the app.
 *
 * Credentials are a local test fixture on the development database, the same way
 * `journeys/portrait.mjs` carries its customer account. They are not a secret and
 * they are not valid anywhere but a dev box.
 */
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"

export const MEDUSA = (process.env.E2E_MEDUSA ?? "http://127.0.0.1:9000").replace(/\/$/, "")
export const STAFF_EMAIL = process.env.E2E_STAFF_EMAIL ?? "e2e.staff@forma.test"
export const STAFF_PASSWORD = process.env.E2E_STAFF_PASSWORD ?? "Forma-e2e-staff-2026"

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url))

/**
 * Signs in, distinguishing the three answers that matter.
 *
 * The route is `/auth/user/emailpass`, not `/admin/auth/user`. Measured on
 * 2026-12-12 against a user the CLI had just created: the admin-prefixed route
 * answered `401 {"message":"Unauthorized"}` for the correct password, while
 * `/auth/user/emailpass` answered `200 {"token":"…"}`. That token is the one the
 * Admin SPA sends as `Authorization: Bearer …`, and it is what the staff routes
 * read.
 *
 * `429` is the API's own per-account throttle (`RATE_LIMITED`, "retry in 148s"),
 * and it is *not* a missing fixture: treating it as one made the journey create a
 * user that already existed and then fail to sign it in. One wait, then give up
 * with the sentence the API printed.
 */
async function signIn() {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await fetch(`${MEDUSA}/auth/user/emailpass`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: STAFF_EMAIL, password: STAFF_PASSWORD }),
    })

    const body = await response.json().catch(() => ({}))

    if (response.status === 200 && typeof body.token === "string") {
      return { token: body.token }
    }

    if (response.status === 429) {
      const seconds = Number(/(\d+)\s*s/.exec(body.message ?? "")?.[1] ?? 60)
      if (attempt === 1) return { rateLimited: body.message ?? "RATE_LIMITED" }
      await new Promise((resolve) => setTimeout(resolve, Math.min(seconds + 2, 170) * 1_000))
      continue
    }

    if (response.status === 401 || response.status === 400) return { missing: true }

    return { error: `${response.status} ${body.message ?? ""}`.trim() }
  }

  return { error: "sign-in loop ended without an answer" }
}

/** `medusa`'s own CLI. `execFileSync` keeps the password out of a shell. */
function medusaCli(args, extraEnv = {}) {
  return execFileSync("pnpm", ["--dir", "apps/medusa", "exec", "medusa", ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: { ...process.env, ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  })
}

/** True when this session may price a commission. */
async function mayPrice(token) {
  const response = await fetch(`${MEDUSA}/admin/custom/commissions/probe-not-a-commission/price`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({}),
  })

  // 403 = authenticated but not allowed; anything else (400 bad body, 404 no such
  // commission) proves the role gate opened.
  return response.status !== 403
}

/**
 * A signed-in staff session that can price commissions.
 *
 * `log` is optional and receives one line per action taken, so a journey can say
 * when it had to create the fixture instead of pretending it already existed.
 */
export async function ensureStaffSession({ role = "admin", log = () => {} } = {}) {
  let result = await signIn()

  if (result.rateLimited) {
    throw new Error(
      `the API's auth throttle is holding ${STAFF_EMAIL} back — ${result.rateLimited}. ` +
        "That is Medusa's per-account limiter, not a missing fixture: wait it out, or set " +
        "E2E_STAFF_EMAIL to another staff account.",
    )
  }
  if (result.error) {
    throw new Error(`signing ${STAFF_EMAIL} in answered ${result.error}`)
  }

  if (result.missing) {
    log(`staff fixture ${STAFF_EMAIL} is missing — creating it with \`medusa user\``)
    try {
      medusaCli(["user", "--email", STAFF_EMAIL, "--password", STAFF_PASSWORD])
    } catch (error) {
      // A user that already exists is the only failure worth tolerating here; the
      // sign-in below is what decides whether the fixture is usable.
      const said = `${error.stdout ?? ""}${error.stderr ?? ""}`
      if (!/already exists/i.test(said)) throw error
    }

    result = await signIn()
    if (result.rateLimited) {
      throw new Error(`the auth throttle answered after creating the fixture — ${result.rateLimited}`)
    }
    if (!result.token) {
      throw new Error(
        `could not sign ${STAFF_EMAIL} in after creating it (${result.error ?? "401"})`,
      )
    }
  }

  const token = result.token

  if (!(await mayPrice(token))) {
    log(`granting ${role} to ${STAFF_EMAIL} with \`grant-staff-role\``)
    medusaCli(["exec", "./src/scripts/grant-staff-role.ts"], {
      FORMA_GRANT_EMAIL: STAFF_EMAIL,
      FORMA_GRANT_ROLE: role,
      FORMA_GRANT_REASON: "e2e fixture (§12 B-3)",
    })

    // The token is fine; authority is read from the database per request.
    if (!(await mayPrice(token))) {
      throw new Error(`${STAFF_EMAIL} still may not price a commission after granting ${role}`)
    }
  }

  return { token, email: STAFF_EMAIL }
}

async function adminJson(path, { token, method = "GET", body } = {}) {
  const response = await fetch(`${MEDUSA}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })

  const payload = await response.json().catch(() => ({}))
  return { status: response.status, payload }
}

/** The staff view of a commission: status, `aggregate_version`, pricing, events. */
export async function getCommission(id, { token }) {
  const { status, payload } = await adminJson(`/admin/custom/commissions/${id}`, { token })
  if (status !== 200 || !payload.commission) {
    throw new Error(`GET /admin/custom/commissions/${id} answered ${status}: ${JSON.stringify(payload)}`)
  }
  return payload.commission
}

/**
 * One legal edge of the commission state machine, as staff.
 *
 * The path from `brief_received` to `deposit_pending` is three edges —
 * `brief_received>review` (artist|admin), `review>quote_sent` and
 * `quote_sent>deposit_pending` (finance|admin) — so a journey that wants the
 * customer to see a deposit walks all three. The aggregate version is read first
 * because the route is compare-and-set: a stale token is `STALE_STATE`, never an
 * overwrite.
 */
export async function transitionCommission(
  id,
  toStatus,
  { token, privateNote = null, customerMessage = null } = {},
) {
  const before = await getCommission(id, { token })

  const { status, payload } = await adminJson(`/admin/custom/commissions/${id}/transition`, {
    token,
    method: "POST",
    body: {
      expected_status: before.status,
      expected_aggregate_version: before.aggregate_version,
      to_status: toStatus,
      customer_message: customerMessage,
      private_note: privateNote,
    },
  })

  if (status !== 200 || !payload.commission) {
    throw new Error(`${before.status}>${toStatus} answered ${status}: ${JSON.stringify(payload)}`)
  }

  return payload.commission
}

/**
 * Writes the immutable price snapshot. Reads the aggregate version first, because
 * the route answers `STALE_STATE` rather than overwriting a newer decision.
 *
 * Amounts are minor units of RON: a 1 250,00 lei portrait with a 500,00 lei
 * deposit and a 750,00 lei balance.
 */
export async function priceCommission(
  id,
  { token, total = 125_000, deposit = 50_000, balance = 75_000, version = "e2e-1" } = {},
) {
  const before = await getCommission(id, { token })

  const { status, payload } = await adminJson(`/admin/custom/commissions/${id}/price`, {
    token,
    method: "POST",
    body: {
      expected_aggregate_version: before.aggregate_version,
      snapshot: {
        schema_version: 1,
        pricing_version: version,
        currency_code: "ron",
        total_minor: total,
        deposit_minor: deposit,
        balance_minor: balance,
      },
    },
  })

  if (status !== 200 || !payload.commission) {
    throw new Error(`pricing answered ${status}: ${JSON.stringify(payload)}`)
  }

  return payload.commission
}
