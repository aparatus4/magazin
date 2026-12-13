import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import type { AdminQuoteDto } from "@forma/contracts/quote"

import { resolveQuotes } from "./container"
import { toAdminQuoteDto } from "./admin-dto"

/**
 * Shared reads for the Admin quote routes (§9.7 item 2577).
 *
 * Every mutation answers with the full Admin DTO rather than a fragment, so the
 * board re-renders one shape after any action and never merges a partial
 * response into a stale row — the same contract the commission board uses.
 */

type LinkRow = { order_id?: string; cart_id?: string }

type LinkService = {
  list: (
    entryPoint: Record<string, Record<string, unknown>>,
    options?: Record<string, unknown>,
  ) => Promise<LinkRow[]>
}

/**
 * The orders and carts this quote already produced.
 *
 * Read through the Remote Link module rather than the Query graph: these are
 * custom Module Links between a custom module and Cart/Order, and `link.list` is
 * the documented read. A failure is not fatal — a quote with no conversion has
 * no link rows, and the board must still render — so an unreadable link table
 * degrades to "no links" while the quote itself renders. The entry-point order
 * mirrors `defineLink(...)` in `src/links/quote-order.ts` and `quote-cart.ts`.
 */
async function readLinkedIds(
  container: MedusaContainer,
  quoteId: string,
): Promise<{ order_ids: string[]; cart_ids: string[] }> {
  const link = container.resolve(ContainerRegistrationKeys.LINK) as unknown as LinkService

  const read = async (
    module: "order" | "cart",
    key: "order_id" | "cart_id",
  ): Promise<string[]> => {
    try {
      const rows = await link.list({
        quotes: { quote_id: quoteId },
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

export async function loadAdminQuote(
  container: MedusaContainer,
  id: string,
): Promise<AdminQuoteDto> {
  const service = resolveQuotes(container)
  const quote = await service.retrieveQuoteOrThrow(id)
  const [assets, events, analysis, links] = await Promise.all([
    service.listAssets(quote.id),
    service.listEventsFor(quote.id),
    service.retrieveLatestAnalysis(quote.id),
    readLinkedIds(container, quote.id),
  ])
  return toAdminQuoteDto(quote, assets, events, analysis, links)
}
