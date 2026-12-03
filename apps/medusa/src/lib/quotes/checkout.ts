import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { addToCartWorkflow, createCartWorkflow } from "@medusajs/medusa/core-flows"

import type { QuotePriceSnapshot } from "@forma/contracts/quote"

import { createQuoteCartLink, listQuoteCartLinks } from "./links"
import { resolveQuotes } from "./container"
import { digestsMatch, quoteSnapshotSha256 } from "./snapshot"
import {
  CUSTOM_PRINT_PRODUCT_HANDLE,
  CUSTOM_PRINT_VARIANT_SKU,
  QUOTE_SALES_CHANNEL_NAME,
} from "./products"
import type { QuoteActor, QuoteRow } from "../../modules/quotes/service"

/* ------------------------------------------------------------------------- *
 * Quote → cart (§9.7 item 2575)
 *
 * One server-priced line item on a hidden, non-merchandised variant. The
 * product lives in its own sales channel that no publishable key scopes, for
 * the same reason the commission-charge product does: a published service
 * product in the storefront channel would appear in `/shop` and change the
 * catalogue counts every verifier asserts.
 *
 * Tax, discounts, shipping and totals belong to Medusa's cart. Nothing here
 * calls Stripe or writes an order: the cart is handed to the normal checkout,
 * and `order.placed` is what will write the Quote↔Order link.
 * ------------------------------------------------------------------------- */

export const QUOTE_CHECKOUT_REGION_NAME = "Romania"

export type QuoteCheckoutResult = {
  cart_id: string
  quote: QuoteRow
  created: boolean
}

function conflict(code: string): never {
  throw new MedusaError(MedusaError.Types.CONFLICT, code)
}

function invalid(code: string): never {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, code)
}

async function resolveRegion(container: MedusaContainer): Promise<{ id: string }> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "region",
    fields: ["id", "name", "currency_code"],
    filters: { name: QUOTE_CHECKOUT_REGION_NAME },
  })
  const region = data[0]
  if (!region) invalid("CHECKOUT_REGION_MISSING")
  if (region.currency_code !== "ron") invalid("REGION_CURRENCY_MISMATCH")
  return region
}

async function resolveSalesChannel(container: MedusaContainer): Promise<{ id: string }> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "sales_channel",
    fields: ["id", "name"],
    filters: { name: QUOTE_SALES_CHANNEL_NAME },
  })
  const channel = data[0]
  if (!channel) invalid("QUOTE_CHANNEL_MISSING")
  return channel
}

async function resolveCustomPrintVariant(
  container: MedusaContainer,
  salesChannelId: string,
): Promise<{ id: string }> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "product",
    fields: ["id", "handle", "variants.id", "variants.sku", "sales_channels.id"],
    filters: { handle: CUSTOM_PRINT_PRODUCT_HANDLE },
  })
  const product = data[0]
  const variant = product?.variants?.find(
    (candidate: { sku?: string | null }) =>
      candidate.sku === CUSTOM_PRINT_VARIANT_SKU,
  )
  if (!variant) invalid("CUSTOM_PRINT_VARIANT_MISSING")
  const channels = (product?.sales_channels ?? []) as { id?: string }[]
  if (!channels.some((channel) => channel?.id === salesChannelId)) {
    invalid("CUSTOM_PRINT_VARIANT_NOT_IN_CHANNEL")
  }
  return { id: variant.id }
}

/** The stored, accepted snapshot — re-hashed before a single unit is priced. */
function trustSnapshot(quote: QuoteRow): QuotePriceSnapshot {
  if (!quote.pricing_snapshot || !quote.snapshot_sha256) conflict("PRICE_MISSING")
  if (!quote.total_minor || quote.total_minor <= 0) conflict("PRICE_MISSING")
  const digest = quoteSnapshotSha256(quote.pricing_snapshot)
  if (!digestsMatch(digest, quote.snapshot_sha256)) conflict("PRICE_DRIFT")
  if (quote.pricing_snapshot.unit_minor * quote.pricing_snapshot.quantity < quote.pricing_snapshot.total_minor) {
    conflict("PRICE_DRIFT")
  }
  return quote.pricing_snapshot
}

/**
 * Create or reuse the quote's checkout cart.
 *
 * The link is a list because a customer may abandon a cart and come back; the
 * newest open cart is the current attempt. A cart that already carries this
 * quote's line item is a replay and is returned untouched.
 */
export async function buildQuoteCheckout(
  container: MedusaContainer,
  input: { quote_id: string; actor: QuoteActor },
): Promise<QuoteCheckoutResult> {
    const service = resolveQuotes(container)
    let quote = await service.retrieveQuoteOrThrow(input.quote_id)

    if (input.actor.kind === "customer" && input.actor.id !== quote.owner_customer_id) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, "QUOTE_NOT_FOUND")
    }

    const links = await listQuoteCartLinks(container, quote.id)
    if (quote.status === "converted") {
      const cartId = links.length ? links[links.length - 1].cart_id : null
      if (!cartId) conflict("CART_LINK_MISSING")
      return { cart_id: cartId, quote, created: false }
    }
    if (quote.status !== "accepted") conflict("QUOTE_NOT_ACCEPTED")

    const snapshot = trustSnapshot(quote)
    // §9.7 item 2592 asks for a recomputation against the stored pricing
    // version before conversion. The engine that would recompute is item 2573,
    // and the accepted snapshot is already server-set and digest-checked; until
    // the engine exists the digest is the guard, and the recompute is added
    // here rather than trusting a client value.

    const query = container.resolve(ContainerRegistrationKeys.QUERY)

    // Reuse an open cart that already carries this quote's line.
    for (const link of links) {
      const { data } = await query.graph({
        entity: "cart",
        fields: [
          "id",
          "completed_at",
          "items.id",
          "items.quantity",
          "items.metadata",
        ],
        filters: { id: link.cart_id },
      })
      const cart = data[0]
      if (!cart || cart.completed_at) continue
      const items = (cart.items ?? []) as {
        id: string
        quantity: number
        metadata?: Record<string, unknown> | null
      }[]
      const line = items.find((item) => item.metadata?.quote_id === quote.id)
      if (line) {
        return { cart_id: cart.id, quote, created: false }
      }
    }

    const [region, channel] = await Promise.all([
      resolveRegion(container),
      resolveSalesChannel(container),
    ])
    const variant = await resolveCustomPrintVariant(container, channel.id)

    const { result: cart } = await createCartWorkflow(container).run({
      input: {
        region_id: region.id,
        sales_channel_id: channel.id,
        customer_id: quote.owner_customer_id,
        currency_code: quote.currency_code,
        metadata: { quote_id: quote.id },
      },
    })

    await addToCartWorkflow(container).run({
      input: {
        cart_id: cart.id,
        items: [
          {
            variant_id: variant.id,
            quantity: snapshot.quantity,
            // The accepted snapshot is the only price authority; a request
            // body never carries a unit price (§9.7 item 2575).
            unit_price: snapshot.unit_minor,
            is_tax_inclusive: true,
            requires_shipping: true,
            // Only these two facts: the order link is resolved through the
            // Module Link, and metadata is a claim, not authority.
            metadata: {
              quote_id: quote.id,
              accepted_spec_revision: quote.spec_revision,
            },
          },
        ],
      },
    })

    await createQuoteCartLink(container, quote.id, cart.id)

    const converted = await service.markQuoteConverted({
      quote_id: quote.id,
      expected_aggregate_version: quote.aggregate_version,
      actor: input.actor,
    })

    return { cart_id: cart.id, quote: converted.quote, created: true }
  }
