import { STAFF_ROLES } from "@forma/contracts/commission"
import { model } from "@medusajs/framework/utils"

/**
 * One staff role grant.
 *
 * A grant is append-only in effect: revoking sets `revoked_at` and the row stays
 * as the audit record of who held which role between two dates. The service
 * never deletes a row, so "who could price a commission in March" is answerable
 * after the fact.
 *
 * `user_id` points at the User module's own id; there is deliberately no foreign
 * key across modules (§5.3, §8.7.3 G1). Only one *active* grant may exist per
 * `(user_id, role)`; the partial unique index that enforces it is added by hand
 * in the module migration, because the DML cannot express a filtered index.
 *
 * `created_at`/`updated_at` are implicit on every Medusa model and must not be
 * redeclared.
 */
export const StaffRoleAssignment = model.define("staff_role_assignment", {
  id: model.id().primaryKey(),
  user_id: model.text(),
  role: model.enum([...STAFF_ROLES]),
  granted_by: model.text(),
  grant_reason: model.text().nullable(),
  granted_at: model.dateTime(),
  revoked_at: model.dateTime().nullable(),
  revoked_by: model.text().nullable(),
  revoke_reason: model.text().nullable(),
})
