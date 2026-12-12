import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import type { AuthContext } from "@medusajs/framework/http"
import { MedusaError, Modules } from "@medusajs/framework/utils"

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
 * header, a body field, or a JWT claim can never name a role: the only inputs are
 * the authenticated actor and the `staff_role_assignment` table.
 *
 * A role lookup that fails answers 503 instead of falling through. Failing open
 * on a database hiccup would turn a transient error into an authorization
 * bypass.
 */

export type StaffRequest = MedusaRequest & {
  auth_context?: AuthContext
  session?: { auth_context?: { actor_id?: unknown; actor_type?: unknown } }
  /** Set by `requireRole`: the roles read from the database for this request. */
  staff_roles?: StaffRole[]
  /**
   * Set by `requireRole`: the Admin user this request acts as. For a session or
   * bearer caller that is the authenticated user; for a secret API key it is the
   * key's `created_by` user, because the key is a credential, not a principal.
   */
  staff_user_id?: string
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

type ApiKeyLookup = {
  listApiKeys: (
    filters: Record<string, unknown>,
    config?: Record<string, unknown>
  ) => Promise<Array<{ created_by?: string | null; type?: string | null }>>
}

/**
 * The Admin user this request acts as, or null.
 *
 * A secret API key authenticates as `actor_type: "api-key"` with the key's own id
 * — Medusa's middleware is explicit about that — so the key has to be resolved to
 * the user who created it before any role can be read. Treating the key id as a
 * user id would find no roles and refuse every automation call; treating the key
 * as authorized by itself would make a leaked key a standing privilege. The
 * creator's roles are the ones that count, so revoking a role also narrows what
 * that user's keys can do.
 */
async function effectiveStaffUserId(
  req: StaffRequest,
  auth: AuthContext
): Promise<string | null> {
  if (auth.actor_type === "user") {
    return typeof auth.actor_id === "string" && auth.actor_id.length > 0
      ? auth.actor_id
      : null
  }

  if (auth.actor_type === "api-key") {
    if (typeof auth.actor_id !== "string" || auth.actor_id.length === 0) return null
    const apiKeys = req.scope.resolve(Modules.API_KEY) as unknown as ApiKeyLookup
    const [key] = await apiKeys.listApiKeys(
      // `type: "secret"` is the same restriction Medusa's own middleware applies
      // before it will accept a Basic credential at all.
      { id: auth.actor_id, type: "secret" },
      { take: 1 }
    )
    const creator = key?.created_by
    return typeof creator === "string" && creator.length > 0 ? creator : null
  }

  // A customer token can never reach here (`authenticate("user")` rejects it),
  // but the guard refuses rather than assuming the matcher was right.
  return null
}

export function requireRole(allowed: readonly StaffRole[]) {
  return async function staffRoleGuard(
    req: StaffRequest,
    res: MedusaResponse,
    next: MedusaNextFunction
  ): Promise<void> {
    const auth = req.auth_context
    if (!auth) {
      sendRefusal(
        res,
        401,
        "unauthorized",
        "AUTHENTICATION_REQUIRED",
        "Admin authentication is required"
      )
      return
    }

    let userId: string | null
    let roles: StaffRole[]
    try {
      userId = await effectiveStaffUserId(req, auth)
      if (userId === null) {
        // An API key whose creator no longer exists, or an actor kind this guard
        // does not speak: authenticated, but with no principal to authorize.
        sendRefusal(
          res,
          403,
          "forbidden",
          "FORBIDDEN_ROLE",
          "This action requires a staff role you do not hold"
        )
        return
      }
      const granted = await resolveStaffAccess(req.scope).listActiveRoles(userId)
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

    req.staff_user_id = userId
    req.staff_roles = roles
    next()
  }
}

/**
 * The handler-level backstop.
 *
 * A route that reached its handler without `requireRole` running has no effective
 * user or roles attached, and this refuses rather than assuming the middleware
 * matcher was right. Same reasoning as the customer routes re-deriving the actor
 * from `auth_context`: a matcher gap must fail closed.
 *
 * The actor `id` is the effective Admin user — for a secret API key, the user who
 * created it — so the event trail names a person even when the call was automated.
 */
export function requireStaffActor(req: StaffRequest): {
  actor: CommissionActor
} {
  const auth = req.auth_context
  if (!auth || (auth.actor_type !== "user" && auth.actor_type !== "api-key")) {
    throw new MedusaError(
      MedusaError.Types.UNAUTHORIZED,
      "AUTHENTICATION_REQUIRED"
    )
  }
  const userId =
    req.staff_user_id ??
    (auth.actor_type === "user" && typeof auth.actor_id === "string"
      ? auth.actor_id
      : null)
  const roles = normaliseStaffRoles(req.staff_roles, STAFF_ROLES)
  if (!userId || roles.length === 0) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "FORBIDDEN_ROLE")
  }
  return { actor: { kind: "user", id: userId, roles } }
}
