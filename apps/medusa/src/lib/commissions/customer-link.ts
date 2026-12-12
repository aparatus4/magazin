import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import { COMMISSIONS_MODULE } from "../../modules/commissions"

/**
 * The Commission↔Customer Module Link is the authorization association; the
 * denormalised `commission.owner_customer_id` is the O(1) index beside it and
 * §8.7.3 G2 requires both to agree.
 *
 * The link is written when the brief is created, dismissed when a compensated
 * draft is purged, and read on every customer-owned access. A missing or
 * mismatched link answers the same uniform 404 the rest of the commission
 * routes use, so a dangling row is never a way in.
 */

type LinkRow = { customer_id?: string }

type LinkService = {
  create: (entryPoint: Record<string, Record<string, unknown>>) => Promise<unknown>
  dismiss: (entryPoint: Record<string, Record<string, unknown>>) => Promise<unknown>
  list: (entryPoint: Record<string, Record<string, unknown>>) => Promise<LinkRow[]>
}

function linkService(container: MedusaContainer): LinkService {
  return container.resolve(ContainerRegistrationKeys.LINK) as unknown as LinkService
}

export async function createCommissionCustomerLink(
  container: MedusaContainer,
  commissionId: string,
  customerId: string
): Promise<void> {
  // Order follows `defineLink(customer, commission)` in
  // `links/commission-customer.ts`: the entry points are passed in the same
  // order the link was defined, or the link service cannot resolve them.
  await linkService(container).create({
    customer: { customer_id: customerId },
    [COMMISSIONS_MODULE]: { commission_id: commissionId },
  })
}

export async function dismissCommissionCustomerLink(
  container: MedusaContainer,
  commissionId: string,
  customerId: string
): Promise<void> {
  await linkService(container).dismiss({
    customer: { customer_id: customerId },
    [COMMISSIONS_MODULE]: { commission_id: commissionId },
  })
}

/**
 * Customer-owned access gate. Requires exactly one link row, and that row to be
 * the commission's `owner_customer_id`. Returns a boolean instead of throwing
 * so each caller can raise its own route's uniform not-found error.
 */
export async function hasMatchingCustomerLink(
  container: MedusaContainer,
  commission: { id: string; owner_customer_id: string }
): Promise<boolean> {
  // An unreadable link service is a backend failure, not an ownership verdict:
  // let it throw rather than turning it into a 404 that hides an outage.
  const rows = await linkService(container).list({
    customer: { customer_id: undefined },
    [COMMISSIONS_MODULE]: { commission_id: commission.id },
  })
  if (rows.length !== 1) return false
  return rows[0]?.customer_id === commission.owner_customer_id
}
