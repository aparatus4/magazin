import type { MedusaContainer } from "@medusajs/framework/types"

import { STAFF_ACCESS_MODULE } from "../../modules/staff-access"
import type StaffAccessModuleService from "../../modules/staff-access/service"

/**
 * Resolve the staff-access service with its real type.
 *
 * `container.resolve` types custom modules as `unknown`; routing every caller
 * through one typed helper means a method rename breaks the typecheck instead of
 * turning into an `undefined is not a function` in an authorization check.
 */
export function resolveStaffAccess(
  container: MedusaContainer
): StaffAccessModuleService {
  return container.resolve(STAFF_ACCESS_MODULE) as StaffAccessModuleService
}
