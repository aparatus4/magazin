import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"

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

/* ------------------------------------------------------------------------- *
 * Quote ↔ Order (§9.7 item 2576)
 *
 * The link is written twice on purpose: synchronously by the completion route,
 * so the response is truthful, and by the `order.placed` subscriber, so an order
 * completed through any other path still gets its quote. Both paths are
 * idempotent and both refuse to overwrite an existing different order: the link
 * is single-use (D-48), and `create` alone would answer `Cannot create multiple
 * links` for the second writer.
 * ------------------------------------------------------------------------- */

/** The quote's one order, if the link exists. */
export async function listQuoteOrderLinks(
  container: MedusaContainer,
  quoteId: string,
): Promise<{ order_id: string }[]> {
  return (await linkService(container).list({
    [QUOTES_MODULE]: { quote_id: quoteId },
    order: { order_id: undefined },
  })) as { order_id: string }[]
}

/**
 * The quote behind a cart, read from the link table — never from line-item
 * metadata, which is a claim the cart's writer chose.
 */
export async function findQuoteByCart(
  container: MedusaContainer,
  cartId: string,
): Promise<string | null> {
  const rows = (await linkService(container).list({
    [QUOTES_MODULE]: { quote_id: undefined },
    cart: { cart_id: cartId },
  })) as { quote_id?: string }[]
  return rows[0]?.quote_id ?? null
}

type EnsureLinkOutcome = "created" | "existing"

function linkConflict(): never {
  throw new MedusaError(MedusaError.Types.CONFLICT, "QUOTE_ORDER_CONFLICT")
}

/**
 * Idempotently associate the quote with its order.
 *
 * A concurrent writer can win between the read and the `create`; the link
 * service refuses the second insert, so that failure is re-read rather than
 * treated as an error. A link that already names a *different* order is the
 * stale-acceptance case the one-to-one link exists to refuse.
 */
export async function ensureQuoteOrderLink(
  container: MedusaContainer,
  quoteId: string,
  orderId: string,
): Promise<EnsureLinkOutcome> {
  const existing = await listQuoteOrderLinks(container, quoteId)
  if (existing.length > 0) {
    if (existing[0]?.order_id !== orderId) linkConflict()
    return "existing"
  }

  try {
    await linkService(container).create({
      [QUOTES_MODULE]: { quote_id: quoteId },
      order: { order_id: orderId },
    })
    return "created"
  } catch {
    // The unique key on the pair, or the one-to-one rule, refused the insert:
    // re-read and let the winner decide.
    const after = await listQuoteOrderLinks(container, quoteId)
    if (after.length > 0 && after[0]?.order_id === orderId) return "existing"
    linkConflict()
  }
}
