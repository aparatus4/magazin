import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import type { AuthContext } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"

import { STAFF_ROLES, type StaffRole } from "@forma/contracts/commission"

import type { CommissionActor } from "../../modules/commissions/service"
import { resolveStaffAccess } from "./container"
import { hasAnyStaffRole, normaliseStaffRoles } from "./policy"

/**
 * The Admin-side authorization guard.
 *
 * Order in `src/api/middlewares.ts` is fixed: `authenticate("user")` first,
 * then the exact-Origin check, then this guard. Authentication supplies an
 * actor; this guard supplies authority by reading the user's live role rows. A
 * header, a body field, or a JWT claim can never name a role: the only input is
 * `auth_context.actor_id`, and the only source is the `staff_role_assignment`
 * table.
 *
 * A role lookup that fails answers 503 instead of falling through. Failing open
 * on a database hiccup would turn a transient error into an authorization
 * bypass.
 */

export type StaffRequest = MedusaRequest & {
  auth_context?: AuthContext
  session?: { auth_context?: { actor_id?: unknown; actor_type?: unknown } }
  /** Set by `requireRole`; absent means the guard did not run. */
  staff_roles?: StaffRole[]
}

function sendRefusal(
  res: MedusaResponse,
  status: number,
  type: string,
  code: string,
  message: string
): void {
  res.status(status).json({ type, code, message })
}

export function requireRole(allowed: readonly StaffRole[]) {
  return async function staffRoleGuard(
    req: StaffRequest,
    res: MedusaResponse,
    next: MedusaNextFunction
  ): Promise<void> {
    const auth = req.auth_context
    if (
      !auth ||
      auth.actor_type !== "user" ||
      typeof auth.actor_id !== "string" ||
      auth.actor_id.length === 0
    ) {
      sendRefusal(
        res,
        401,
        "unauthorized",
        "AUTHENTICATION_REQUIRED",
        "Admin authentication is required"
      )
      return
    }

    let roles: StaffRole[]
    try {
      const granted = await resolveStaffAccess(req.scope).listActiveRoles(
        auth.actor_id
      )
      roles = normaliseStaffRoles(granted, STAFF_ROLES)
    } catch (error) {
      // Name the failure, never the user id or the token: this line is the only
      // trace an operator needs to tell "no role" from "module unreachable".
      console.error(
        `[staff-access] role resolution failed: ${
          error instanceof Error ? error.name : "UnknownError"
        }`
      )
      sendRefusal(
        res,
        503,
        "service_unavailable",
        "STAFF_ACCESS_UNAVAILABLE",
        "Staff access could not be checked; retry shortly"
      )
      return
    }

    if (!hasAnyStaffRole(roles, allowed)) {
      sendRefusal(
        res,
        403,
        "forbidden",
        "FORBIDDEN_ROLE",
        "This action requires a staff role you do not hold"
      )
      return
    }

    req.staff_roles = roles
    next()
  }
}

/**
 * The handler-level backstop.
 *
 * A route that reached its handler without `requireRole` running has no roles
 * attached, and this refuses rather than assuming the middleware matcher was
 * right. Same reasoning as the customer routes re-deriving the actor from
 * `auth_context`: a matcher gap must fail closed.
 */
export function requireStaffActor(req: StaffRequest): {
  actor: CommissionActor
} {
  const auth = req.auth_context
  if (
    !auth ||
    auth.actor_type !== "user" ||
    typeof auth.actor_id !== "string" ||
    auth.actor_id.length === 0
  ) {
    throw new MedusaError(
      MedusaError.Types.UNAUTHORIZED,
      "AUTHENTICATION_REQUIRED"
    )
  }
  const roles = normaliseStaffRoles(req.staff_roles, STAFF_ROLES)
  if (roles.length === 0) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "FORBIDDEN_ROLE")
  }
  return { actor: { kind: "user", id: auth.actor_id, roles } }
}
