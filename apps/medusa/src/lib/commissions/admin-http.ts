import type { MedusaContainer } from "@medusajs/framework/types"

import { resolveCommissions } from "./container"
import {
  toAdminCommissionDto,
  type AdminCommissionDto,
} from "./admin-dto"

/**
 * Shared reads for the Admin commission routes.
 *
 * Every mutation answers with the full Admin DTO rather than a fragment, so the
 * board can re-render one shape after any action and never has to merge a
 * partial response into a stale row.
 */
export async function loadAdminCommission(
  container: MedusaContainer,
  id: string
): Promise<AdminCommissionDto> {
  const service = resolveCommissions(container)
  const commission = await service.retrieveCommissionOrThrow(id)
  const [assets, events, charges] = await Promise.all([
    service.listAssets(commission.id),
    service.listCommissionEventsFor(commission.id),
    service.listChargesFor(commission.id),
  ])
  return toAdminCommissionDto(commission, assets, events, charges)
}
