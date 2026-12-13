import { MedusaError } from "@medusajs/framework/utils"

import { COMMISSION_ASSET_UPLOAD_STATUSES } from "@forma/contracts/commission"
import type { CommissionAssetRole, CommissionStatus } from "@forma/contracts/commission"
import type { CommissionActor, CommissionRow } from "../../modules/commissions/service"

/**
 * Who may upload what, and when (§9.6, §8.7.3 G2/G12).
 *
 * This lives outside the workflow so the same rule is available to the Store and
 * Admin routes and to the verifier. It is pure: it reads the row it is given and
 * throws a typed error, so a wrong combination cannot be "fixed up" later in the
 * workflow by a second, weaker check.
 */

/**
 * Uploads are meaningless once the object is on its way out.
 *
 * The table lives in `@forma/contracts` because the Admin board asks the same
 * question: a control offered here and refused there is a refusal that reads as
 * a bug (measured 2026-12-13 on "Upload proof" in `deposit_pending`).
 */
export const UPLOAD_ALLOWED_STATUSES = COMMISSION_ASSET_UPLOAD_STATUSES

/** Roles a given actor kind may request at all. */
export function assertActorMayRequestRole(actor: CommissionActor, role: CommissionAssetRole): void {
  if (actor.kind === "customer") {
    if (role !== "source_photo") {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "FORBIDDEN_ROLE")
    }
    return
  }

  if (actor.kind === "user") {
    // Proof and final renders are studio output: artist or admin only. A
    // finance or ops account has no business writing files into a commission.
    const allowed = actor.roles.includes("artist") || actor.roles.includes("admin")
    if (!allowed) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "FORBIDDEN_ROLE")
    return
  }

  // `system` and `worker` never mint customer-facing upload intents.
  throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "FORBIDDEN_ACTOR")
}

/**
 * Ownership plus state. The owner comparison is the IDOR guard (§8.7.3 G2):
 * a customer who is not `owner_customer_id` gets the same uniform refusal as a
 * commission that does not exist, so the endpoint cannot be used to probe ids.
 */
export function assertUploadAllowed(input: {
  actor: CommissionActor
  commission: Pick<CommissionRow, "id" | "status" | "owner_customer_id">
  role: CommissionAssetRole
}): void {
  const { actor, commission, role } = input

  if (actor.kind === "customer" && actor.id !== commission.owner_customer_id) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "COMMISSION_NOT_FOUND")
  }
  assertActorMayRequestRole(actor, role)

  const allowed = UPLOAD_ALLOWED_STATUSES[role]
  if (!allowed.includes(commission.status)) {
    throw new MedusaError(
      MedusaError.Types.CONFLICT,
      `UPLOAD_NOT_ALLOWED_IN_${commission.status.toUpperCase()}`
    )
  }
}
