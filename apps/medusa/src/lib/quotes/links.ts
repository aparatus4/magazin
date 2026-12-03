import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import { QUOTES_MODULE } from "../../modules/quotes"

/**
 * Quote↔Customer and Quote↔Cart Module Links (§9.7 item 2560).
 *
 * `quote.owner_customer_id` is the denormalised index; the link is the
 * authorization association, and §8.7.3 G2 requires both to agree on every
 * customer-owned read. The order of the entry points follows the
 * `defineLink(...)` arguments in `src/links/*`, or the link service cannot
 * resolve them.
 */

type LinkRow = { customer_id?: string; cart_id?: string }

type LinkService = {
  create: (entryPoint: Record<string, Record<string, unknown>>) => Promise<unknown>
  dismiss: (entryPoint: Record<string, Record<string, unknown>>) => Promise<unknown>
  list: (entryPoint: Record<string, Record<string, unknown>>) => Promise<LinkRow[]>
}

function linkService(container: MedusaContainer): LinkService {
  return container.resolve(ContainerRegistrationKeys.LINK) as unknown as LinkService
}

export async function createQuoteCustomerLink(
  container: MedusaContainer,
  quoteId: string,
  customerId: string,
): Promise<void> {
  await linkService(container).create({
    customer: { customer_id: customerId },
    [QUOTES_MODULE]: { quote_id: quoteId },
  })
}

export async function dismissQuoteCustomerLink(
  container: MedusaContainer,
  quoteId: string,
  customerId: string,
): Promise<void> {
  await linkService(container).dismiss({
    customer: { customer_id: customerId },
    [QUOTES_MODULE]: { quote_id: quoteId },
  })
}

/**
 * Customer-owned access gate. Exactly one live row, and that row must name the
 * quote's own owner. An unreadable link service is a backend failure, not an
 * ownership verdict, so it throws instead of answering 404.
 */
export async function hasMatchingQuoteCustomerLink(
  container: MedusaContainer,
  quote: { id: string; owner_customer_id: string },
): Promise<boolean> {
  const rows = await linkService(container).list({
    customer: { customer_id: undefined },
    [QUOTES_MODULE]: { quote_id: quote.id },
  })
  if (rows.length !== 1) return false
  return rows[0]?.customer_id === quote.owner_customer_id
}

/** One quote, many checkout attempts: the newest cart row is the live one. */
export async function createQuoteCartLink(
  container: MedusaContainer,
  quoteId: string,
  cartId: string,
): Promise<void> {
  await linkService(container).create({
    [QUOTES_MODULE]: { quote_id: quoteId },
    cart: { cart_id: cartId },
  })
}

export async function listQuoteCartLinks(
  container: MedusaContainer,
  quoteId: string,
): Promise<{ cart_id: string }[]> {
  return (await linkService(container).list({
    [QUOTES_MODULE]: { quote_id: quoteId },
    cart: { cart_id: undefined },
  })) as { cart_id: string }[]
}
