import type { MedusaContainer } from "@medusajs/framework/types"

import { COMMISSIONS_MODULE } from "../../modules/commissions"
import type CommissionsModuleService from "../../modules/commissions/service"

/**
 * Resolve the commissions service with its real type.
 *
 * `container.resolve` types custom modules as `unknown`; every workflow and
 * subscriber goes through here so a method rename breaks the typecheck rather
 * than failing at runtime in a payment path.
 */
export function resolveCommissions(container: MedusaContainer): CommissionsModuleService {
  return container.resolve(COMMISSIONS_MODULE) as CommissionsModuleService
}
