import { parseArgs } from "node:util"

import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"

import { STAFF_ROLES, type StaffRole } from "@forma/contracts/commission"

import { resolveStaffAccess } from "../lib/staff-access/container"

/* eslint-disable no-console */

/**
 * Flags: `--email` (required), `--role` (required), `--revoke`, `--reason "…"`.
 *
 * Run it through the CLI with the values in the environment, not as flags:
 *
 *   FORMA_GRANT_EMAIL=ops@studio.test FORMA_GRANT_ROLE=ops \
 *     medusa exec ./src/scripts/grant-staff-role.ts
 *
 * `medusa exec` owns argv — its yargs layer rejects an unknown `--email`, and the
 * `--` that would silence it makes node's own `parseArgs` treat the flags as
 * positionals. Environment variables are the one channel that survives both, and
 * they are what `forma admin` uses. A direct `node`/`tsx` run still accepts the
 * flags, so both entry points work.
 *
 * The bootstrap path for staff roles (§8.7.3 G12, D-29).
 *
 * There is a deliberate chicken-and-egg: every Admin commission route requires a
 * role, and the first role has to come from somewhere the API cannot authorize.
 * That somewhere is this operator-run command, executed with database access by
 * whoever provisions the deployment. It is not reachable over HTTP, so it cannot
 * be used to self-grant.
 *
 * The Admin user itself is created with `medusa user`; this command refuses an
 * email that has no user, rather than writing a grant for an id nobody can log in
 * as.
 *
 */
export default async function grantStaffRole({ container }: ExecArgs) {
  const { values } = parseArgs({
    allowPositionals: true,
    options: {
      email: { type: "string" },
      role: { type: "string" },
      reason: { type: "string" },
      revoke: { type: "boolean", default: false },
    },
  })

  const email = (values.email ?? process.env.FORMA_GRANT_EMAIL)?.trim().toLowerCase()
  const role = (values.role ?? process.env.FORMA_GRANT_ROLE) as StaffRole | undefined

  if (!email) {
    throw new Error(
      "Missing --email. Usage: medusa exec ./src/scripts/grant-staff-role.ts --email you@studio.test --role ops [--revoke] [--reason \"...\"]"
    )
  }
  if (!role || !(STAFF_ROLES as readonly string[]).includes(role)) {
    throw new Error(
      `Missing or unknown --role. Expected one of: ${STAFF_ROLES.join(", ")}`
    )
  }

  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data: users } = await query.graph({
    entity: "user",
    fields: ["id", "email"],
    filters: { email },
  })
  const user = users[0] as { id: string; email: string } | undefined
  if (!user) {
    throw new Error(
      `No Admin user with email ${email}. Create one first: pnpm --dir apps/medusa exec medusa user --email ${email} --password '<password>'`
    )
  }

  const staffAccess = resolveStaffAccess(container)
  const reason =
    values.reason?.trim() || process.env.FORMA_GRANT_REASON?.trim() || "operator bootstrap"
  const revoke = values.revoke || process.env.FORMA_GRANT_REVOKE === "true"

  if (revoke) {
    const revoked = await staffAccess.revokeRole({
      user_id: user.id,
      role,
      revoked_by: "cli:medusa-exec",
      reason,
    })
    console.log(`revoked ${role} from ${user.email} (assignment ${revoked.id})`)
    return
  }

  const granted = await staffAccess.grantRole({
    user_id: user.id,
    role,
    granted_by: "cli:medusa-exec",
    reason,
  })
  console.log(
    `granted ${role} to ${user.email} (assignment ${granted.id}, active roles: ${(
      await staffAccess.listActiveRoles(user.id)
    ).join(", ")})`
  )
}
