import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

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

type LinkRow = { order_id?: string; cart_id?: string }

/**
 * The linked orders and carts for one commission, as ids.
 *
 * Read through the Remote Link module (`ContainerRegistrationKeys.LINK`) rather
 * than the Query graph: these are custom Module Links between a custom module and
 * Cart/Order, and `link.list` is the documented read. A failure is not fatal —
 * a commission with no cart yet legitimately has no link rows, and the board
 * must still render — so an unreadable link table degrades to "no links" while
 * the commission itself renders.
 */
async function readLinkedIds(
  container: MedusaContainer,
  commissionId: string
): Promise<{ order_ids: string[]; cart_ids: string[] }> {
  const link = container.resolve(ContainerRegistrationKeys.LINK) as unknown as {
    list: (
      entryPoint: Record<string, Record<string, unknown>>,
      options?: Record<string, unknown>
    ) => Promise<LinkRow[]>
  }

  const read = async (
    module: "order" | "cart",
    key: "order_id" | "cart_id"
  ): Promise<string[]> => {
    try {
      const rows = await link.list({
        commissions: { commission_id: commissionId },
        [module]: { [key]: undefined },
      })
      return rows
        .map((row) => row[key])
        .filter((id): id is string => typeof id === "string" && id.length > 0)
    } catch {
      return []
    }
  }

  const [order_ids, cart_ids] = await Promise.all([
    read("order", "order_id"),
    read("cart", "cart_id"),
  ])

  return { order_ids, cart_ids }
}

export async function loadAdminCommission(
  container: MedusaContainer,
  id: string
): Promise<AdminCommissionDto> {
  const service = resolveCommissions(container)
  const commission = await service.retrieveCommissionOrThrow(id)
  const [assets, events, charges, links] = await Promise.all([
    service.listAssets(commission.id),
    service.listCommissionEventsFor(commission.id),
    service.listChargesFor(commission.id),
    readLinkedIds(container, commission.id),
  ])
  return toAdminCommissionDto(commission, assets, events, charges, links)
}
