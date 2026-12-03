import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { MedusaError } from "@medusajs/framework/utils"

import { STAFF_ROLES, type StaffRole } from "@forma/contracts/commission"

import { sendCommissionError } from "../../../../lib/commissions/http"
import { resolveStaffAccess } from "../../../../lib/staff-access/container"
import {
  requireStaffActor,
  type StaffRequest,
} from "../../../../lib/staff-access/require-role"

/**
 * GET /admin/custom/staff — the staff directory the commission board needs.
 *
 * The board has to answer two questions that no existing route could:
 * "which users may be assigned a commission" (the assign workflow accepts only
 * an `artist`, so the picker has to offer artists) and "which actions may *I*
 * see" (the price form is finance-only, proof sending artist-only). Both depend
 * on role grants, and roles only exist in the `staff_access` module.
 *
 * It reads like Medusa's own `/admin/users` (id, email, name) plus the live role
 * set. No role value is accepted from the caller: the `role` query parameter is
 * a read filter, and `viewer` is derived from the guard that already ran, so a
 * browser cannot ask "am I an admin?" and get a yes.
 *
 * Authority is `read` (any staff member) — the same set that may read a
 * commission — because a picker is meaningless if only ops can see the names.
 */
const DIRECTORY_LIMIT = 100

export async function GET(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor } = requireStaffActor(req as StaffRequest)

    const requested = typeof req.query.role === "string" ? req.query.role.trim() : null
    if (requested !== null && !(STAFF_ROLES as readonly string[]).includes(requested)) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "UNKNOWN_STAFF_ROLE")
    }

    const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
    const { data: users } = await query.graph({
      entity: "user",
      fields: ["id", "email", "first_name", "last_name"],
      pagination: { take: DIRECTORY_LIMIT, skip: 0 },
    })

    const rows = (users ?? []) as Array<{
      id: string
      email?: string | null
      first_name?: string | null
      last_name?: string | null
    }>

    const rolesByUser = await resolveStaffAccess(req.scope).listRolesForUsers(
      rows.map((user) => user.id)
    )

    const staff = rows
      .map((user) => ({
        id: user.id,
        email: user.email ?? null,
        first_name: user.first_name ?? null,
        last_name: user.last_name ?? null,
        roles: (rolesByUser[user.id] ?? []) as StaffRole[],
      }))
      .filter((user) => (requested === null ? true : user.roles.includes(requested as StaffRole)))

    res.status(200).setHeader("Cache-Control", "no-store").json({
      staff,
      count: staff.length,
      limit: DIRECTORY_LIMIT,
      viewer: { id: actor.id, roles: actor.roles },
    })
  } catch (error) {
    sendCommissionError(res, error)
  }
}
