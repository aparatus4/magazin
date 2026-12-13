import type { Context } from "@medusajs/framework/types"
import type { EntityManager } from "@medusajs/framework/mikro-orm/knex"
import {
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaError,
  MedusaService,
} from "@medusajs/framework/utils"

import { STAFF_ROLES, type StaffRole } from "@forma/contracts/commission"

import { StaffRoleAssignment } from "./models/staff-role-assignment"

/* ------------------------------------------------------------------------- *
 * Row shapes
 *
 * The service factory returns untyped rows; these interfaces are this module's
 * own reading of its table, so a schema change breaks the typecheck instead of
 * silently writing `undefined`.
 * ------------------------------------------------------------------------- */

export type StaffRoleAssignmentRow = {
  id: string
  user_id: string
  role: StaffRole
  granted_by: string
  grant_reason: string | null
  granted_at: Date | string
  revoked_at: Date | string | null
  revoked_by: string | null
  revoke_reason: string | null
}

export type GrantStaffRoleInput = {
  user_id: string
  role: StaffRole
  /** The Admin user granting it, from `auth_context.actor_id` — never a body. */
  granted_by: string
  reason?: string | null
}

export type RevokeStaffRoleInput = {
  user_id: string
  role: StaffRole
  revoked_by: string
  reason?: string | null
}

export type ListAssignmentsInput = {
  user_id?: string
  include_revoked?: boolean
  limit?: number
  offset?: number
}

const MAX_REASON = 500
const MAX_PAGE = 100

function invalid(message: string): never {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, message)
}

function notFound(message: string): never {
  throw new MedusaError(MedusaError.Types.NOT_FOUND, message)
}

function conflict(message: string): never {
  throw new MedusaError(MedusaError.Types.CONFLICT, message)
}

function assertKnownRole(role: unknown): StaffRole {
  if (typeof role !== "string" || !(STAFF_ROLES as readonly string[]).includes(role)) {
    invalid("UNKNOWN_STAFF_ROLE")
  }
  return role as StaffRole
}

function optionalReason(reason: string | null | undefined): string | null {
  if (reason === undefined || reason === null) return null
  const trimmed = String(reason).trim()
  if (trimmed.length === 0) return null
  if (trimmed.length > MAX_REASON) invalid("REASON_TOO_LONG")
  return trimmed
}

/**
 * PostgreSQL 23505, however many wrappers sit between us and the driver.
 * MikroORM surfaces the driver error either as `code` or under `driverError`.
 */
function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error
  for (let depth = 0; depth < 4 && current; depth += 1) {
    const candidate = current as {
      code?: unknown
      driverError?: unknown
      cause?: unknown
    }
    if (candidate.code === "23505") return true
    current = candidate.driverError ?? candidate.cause
  }
  return false
}

/**
 * A duplicate active grant, however the error reaches us.
 *
 * Medusa's `dbErrorMapper` replaces a raw 23505 with a `MedusaError` whose type
 * is `invalid_data` and whose message is "<model> with <fields> already exists",
 * so a driver-code check alone silently misses it — which is what the
 * concurrent-grant probe caught. Both shapes are accepted; the message test is
 * narrow to this table's create (a validation refusal never says "already
 * exists"), so it cannot mask a real input error.
 */
function isDuplicateGrant(error: unknown): boolean {
  if (isUniqueViolation(error)) return true
  const candidate = error as {
    __isMedusaError?: unknown
    type?: unknown
    message?: unknown
  }
  return (
    candidate?.__isMedusaError === true &&
    candidate.type === "invalid_data" &&
    typeof candidate.message === "string" &&
    /already exists/i.test(candidate.message)
  )
}

type InjectedDependencies = {
  baseRepository: any
  staffRoleAssignmentRepository: any
}

class StaffAccessModuleService extends MedusaService({
  StaffRoleAssignment,
}) {
  protected baseRepository_: any
  protected staffRoleAssignmentRepository_: any

  constructor(dependencies: InjectedDependencies) {
    super(...arguments)
    this.baseRepository_ = dependencies.baseRepository
    this.staffRoleAssignmentRepository_ =
      dependencies.staffRoleAssignmentRepository
  }

  /* --------------------------------------------------------------------- *
   * Reads
   * --------------------------------------------------------------------- */

  /**
   * The roles a user holds right now.
   *
   * This is the only authorization source: a caller with no active row has no
   * authority, whatever token or header it presented.
   */
  @InjectManager()
  async listActiveRoles(
    user_id: string,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<StaffRole[]> {
    if (typeof user_id !== "string" || user_id.length === 0) return []
    const assignments: StaffRoleAssignmentRow[] =
      await this.staffRoleAssignmentRepository_.find(
        {
          where: { user_id, revoked_at: null },
          options: { orderBy: { granted_at: "ASC" } },
        },
        context
      )
    return assignments.map((assignment) => assertKnownRole(assignment.role))
  }

  /** Active roles for several users at once, for list views. */
  @InjectManager()
  async listRolesForUsers(
    user_ids: string[],
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<Record<string, StaffRole[]>> {
    const unique = [...new Set(user_ids.filter((id) => typeof id === "string" && id.length > 0))]
    if (unique.length === 0) return {}

    const assignments: StaffRoleAssignmentRow[] =
      await this.staffRoleAssignmentRepository_.find(
        {
          where: { user_id: { $in: unique }, revoked_at: null },
          options: { orderBy: { granted_at: "ASC" } },
        },
        context
      )

    const result: Record<string, StaffRole[]> = {}
    for (const user_id of unique) result[user_id] = []
    for (const assignment of assignments) {
      result[assignment.user_id]?.push(assertKnownRole(assignment.role))
    }
    return result
  }

  /**
   * The grant/revoke trail. `include_revoked` is opt-in because the active set
   * is what every authorization decision needs; the history is an audit view.
   */
  @InjectManager()
  async listAssignments(
    input: ListAssignmentsInput = {},
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<{ assignments: StaffRoleAssignmentRow[]; count: number }> {
    const filters: Record<string, unknown> = {}
    if (typeof input.user_id === "string" && input.user_id.length > 0) {
      filters.user_id = input.user_id
    }
    if (!input.include_revoked) filters.revoked_at = null

    const take = Math.min(Math.max(input.limit ?? 50, 1), MAX_PAGE)
    const skip = Math.max(input.offset ?? 0, 0)

    const [assignments, count] =
      await this.staffRoleAssignmentRepository_.findAndCount(
        {
          where: filters,
          options: {
            limit: take,
            offset: skip,
            orderBy: { granted_at: "DESC" },
          },
        },
        context
      )

    return { assignments, count }
  }

  /* --------------------------------------------------------------------- *
   * Writes
   *
   * Repository writes only flush inside `@InjectTransactionManager`; a method
   * with just `@InjectManager` returns the mutated entity and silently leaves
   * the row unchanged. Every write here is public `@InjectManager` →
   * protected `@InjectTransactionManager`.
   * --------------------------------------------------------------------- */

  @InjectManager()
  async grantRole(
    input: GrantStaffRoleInput,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<StaffRoleAssignmentRow> {
    try {
      return await this.grantRole_(input, context)
    } catch (error) {
      // A concurrent duplicate aborts the insert's transaction. The re-read has
      // to happen out here, on a usable connection: inside the aborted
      // transaction every statement answers 25P02 "current transaction is
      // aborted", so the idempotent answer would be unreachable and the caller
      // would see a driver error instead of the row that won the race.
      if (isDuplicateGrant(error)) {
        const role = assertKnownRole(input.role)
        const user_id = typeof input.user_id === "string" ? input.user_id.trim() : ""
        if (user_id.length > 0) {
          const raced: StaffRoleAssignmentRow[] =
            await this.staffRoleAssignmentRepository_.find(
              { where: { user_id, role, revoked_at: null }, options: { limit: 1 } },
              context
            )
          if (raced.length > 0) return raced[0]
        }
      }
      throw error
    }
  }

  @InjectTransactionManager()
  protected async grantRole_(
    input: GrantStaffRoleInput,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<StaffRoleAssignmentRow> {
    const role = assertKnownRole(input.role)
    if (typeof input.user_id !== "string" || input.user_id.trim().length === 0) {
      invalid("USER_ID_REQUIRED")
    }
    if (typeof input.granted_by !== "string" || input.granted_by.trim().length === 0) {
      invalid("GRANTED_BY_REQUIRED")
    }
    const user_id = input.user_id.trim()

    // Idempotent: re-granting a role the user already holds returns the live
    // row instead of stacking a second one. A concurrent duplicate is caught by
    // the partial unique index and answered the same way.
    const existing: StaffRoleAssignmentRow[] =
      await this.staffRoleAssignmentRepository_.find(
        { where: { user_id, role, revoked_at: null }, options: { limit: 1 } },
        context
      )
    if (existing.length > 0) return existing[0]

    const [created] = await this.staffRoleAssignmentRepository_.create(
      [
        {
          user_id,
          role,
          granted_by: input.granted_by.trim(),
          grant_reason: optionalReason(input.reason),
          granted_at: new Date(),
          revoked_at: null,
          revoked_by: null,
          revoke_reason: null,
        },
      ],
      context
    )
    return created
  }

  @InjectManager()
  async revokeRole(
    input: RevokeStaffRoleInput,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<StaffRoleAssignmentRow> {
    return await this.revokeRole_(input, context)
  }

  @InjectTransactionManager()
  protected async revokeRole_(
    input: RevokeStaffRoleInput,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<StaffRoleAssignmentRow> {
    const role = assertKnownRole(input.role)
    const user_id = typeof input.user_id === "string" ? input.user_id.trim() : ""
    if (user_id.length === 0) invalid("USER_ID_REQUIRED")
    if (typeof input.revoked_by !== "string" || input.revoked_by.trim().length === 0) {
      invalid("REVOKED_BY_REQUIRED")
    }

    const active: StaffRoleAssignmentRow[] =
      await this.staffRoleAssignmentRepository_.find(
        { where: { user_id, role, revoked_at: null }, options: { limit: 1 } },
        context
      )
    if (active.length === 0) notFound("ROLE_NOT_ASSIGNED")

    const [revoked] = await this.staffRoleAssignmentRepository_.update(
      [
        {
          entity: active[0],
          update: {
            revoked_at: new Date(),
            revoked_by: input.revoked_by.trim(),
            revoke_reason: optionalReason(input.reason),
          },
        },
      ],
      context
    )
    if (!revoked) conflict("ROLE_REVOKE_FAILED")
    return revoked
  }
}

export { STAFF_ROLES }
export default StaffAccessModuleService
