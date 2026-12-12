import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError, Modules } from "@medusajs/framework/utils"
import {
  addShippingMethodToCartWorkflow,
  addToCartWorkflow,
  completeCartWorkflowId,
  createCartWorkflow,
  createPaymentCollectionForCartWorkflow,
  createPaymentSessionsWorkflow,
  listShippingOptionsForCartWorkflow,
  updateCartWorkflow,
} from "@medusajs/medusa/core-flows"

import type { QuotePriceSnapshot } from "@forma/contracts/quote"
import { fromMedusaAmount, toMedusaAmount } from "@forma/contracts/money"

import {
  createQuoteCartLink,
  ensureQuoteOrderLink,
  listQuoteCartLinks,
  listQuoteOrderLinks,
} from "./links"
import { resolveQuotes } from "./container"
import { digestsMatch, quoteSnapshotSha256 } from "./snapshot"
import {
  findRulesByVersion,
  loadQuotePricingBook,
  quotePriceDrift,
  verifyQuoteSnapshot,
} from "../../modules/quotes/pricing"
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

async function resolveRegion(
  container: MedusaContainer,
): Promise<{ id: string; currency_code: string; payment_providers?: { id?: string }[] }> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "region",
    fields: ["id", "name", "currency_code", "payment_providers.id"],
    filters: { name: QUOTE_CHECKOUT_REGION_NAME },
  })
  const region = data[0] as
    | { id: string; currency_code: string; payment_providers?: { id?: string }[] }
    | undefined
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
function trustSnapshot(
  container: MedusaContainer,
  quote: QuoteRow,
): QuotePriceSnapshot {
  if (!quote.pricing_snapshot || !quote.snapshot_sha256) conflict("PRICE_MISSING")
  if (!quote.total_minor || quote.total_minor <= 0) conflict("PRICE_MISSING")
  const digest = quoteSnapshotSha256(quote.pricing_snapshot)
  if (!digestsMatch(digest, quote.snapshot_sha256)) conflict("PRICE_DRIFT")
  // The sum must reproduce from its own components. The old check here was
  // `unit × quantity >= total`, which encoded the per-piece setup fee the
  // owner's document contradicts; the engine's re-verification is the honest
  // invariant (§9.7 item 2577).
  if (!verifyQuoteSnapshot(quote.pricing_snapshot)) conflict("PRICE_DRIFT")

  // §9.7 item 2596: recompute at the version the customer accepted.
  //
  // The digest above proves the snapshot was not edited; this proves the book
  // still says what it said. Both are needed — a snapshot can be perfectly
  // self-consistent and still describe a price the studio no longer charges,
  // because a published version was edited in place, removed, or the formula
  // changed under it (D-72: a published version is immutable; new numbers mean
  // a new version). The accepted price is never silently replaced: the
  // conversion refuses and a person looks.
  //
  // With no book configured there is nothing to drift against — the studio is
  // staff-pricing every quote — so the check is skipped rather than blocking a
  // conversion the book cannot speak to.
  const book = loadQuotePricingBook()
  if (book.ok) {
    const rules = findRulesByVersion(book.book, quote.pricing_snapshot.pricing_version)
    const reason = rules
      ? quotePriceDrift(
          quote.pricing_snapshot,
          {
            process_key: quote.process_key,
            material_key: quote.material_key,
            infill_percent: quote.infill_percent,
            layer_height_mm: quote.layer_height_mm,
          },
          rules,
        )
      : "PRICING_VERSION_MISSING"
    if (reason) {
      // The customer gets one code; the operator gets the reason, because this
      // is a price-book deployment error and nobody should discover it from a
      // customer. Error level reaches Sentry through the redacting logger.
      container.resolve(ContainerRegistrationKeys.LOGGER).error(
        `QUOTE_PRICE_REVALIDATION_FAILED reason=${reason} quote_id=${quote.id} ` +
          `pricing_version=${quote.pricing_snapshot.pricing_version}`,
      )
      conflict("PRICE_DRIFT")
    }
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

    // §9.7 item 2596's recomputation now lives inside `trustSnapshot`: the
    // snapshot is digest-checked, arithmetic-checked, and re-priced against the
    // book at its own `pricing_version` before a single unit is charged. What
    // reaches this point is a price the studio still stands behind.
    const snapshot = trustSnapshot(container, quote)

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

    // The per-order setup fee (and, when it applies, the minimum top-up) has no
    // place inside a per-piece unit price — the owner's own formula is
    // `total = setup + unit × quantity` — so it is one second line, and the
    // cart's item total then reproduces the accepted total exactly. It carries
    // no `quote_id`: the claim at `order.placed` is about the priced line, and a
    // second claiming line is refused as ambiguous.
    const adjustmentMinor =
      snapshot.total_minor - snapshot.unit_minor * snapshot.quantity
    if (!Number.isInteger(adjustmentMinor) || adjustmentMinor < 0) {
      conflict("PRICE_DRIFT")
    }

    await addToCartWorkflow(container).run({
      input: {
        cart_id: cart.id,
        items: [
          {
            variant_id: variant.id,
            quantity: snapshot.quantity,
            // The accepted snapshot is the only price authority; a request
            // body never carries a unit price (§9.7 item 2575). The snapshot is
            // bani and Medusa stores major units, so it crosses the one RON
            // boundary here — writing `snapshot.unit_minor` straight in turned a
            // 61.00 RON line into 6,100.00 RON and an 860,000 bani PaymentIntent.
            unit_price: toMedusaAmount(snapshot.unit_minor),
            is_tax_inclusive: true,
            requires_shipping: true,
            // Only these two facts: the order link is resolved through the
            // Module Link, and metadata is a claim, not authority.
            metadata: {
              quote_id: quote.id,
              accepted_spec_revision: quote.spec_revision,
            },
          },
          ...(adjustmentMinor > 0
            ? [
                {
                  variant_id: variant.id,
                  quantity: 1,
                  title: "Setup & minimum",
                  subtitle: "One-off, charged once per order",
                  unit_price: toMedusaAmount(adjustmentMinor),
                  is_tax_inclusive: true,
                  requires_shipping: false,
                  metadata: {
                    quote_adjustment_for: quote.id,
                    accepted_spec_revision: quote.spec_revision,
                  },
                },
              ]
            : []),
        ],
      },
    })

    // The write is checked, not assumed. This line is where the 100× defect
    // lived, and `verify:quote-checkout` could not see it because it compared
    // amounts to each other: the proof is an absolute read-back of what Medusa
    // actually stored, in bani, against the snapshot.
    const { data: writtenCarts } = await query.graph({
      entity: "cart",
      fields: [
        "id",
        "item_total",
        "items.id",
        "items.unit_price",
        "items.quantity",
        "items.metadata",
      ],
      filters: { id: cart.id },
    })
    const written = writtenCarts[0] as
      | { item_total?: number | string | null; items?: unknown[] }
      | undefined
    const writtenItems = (written?.items ?? []) as {
      unit_price?: number | string | null
      quantity?: number | null
      metadata?: Record<string, unknown> | null
    }[]
    const writtenLine = writtenItems.find(
      (item) => item.metadata?.quote_id === quote.id,
    )
    const writtenUnitMinor =
      writtenLine?.unit_price === null || writtenLine?.unit_price === undefined
        ? null
        : fromMedusaAmount(writtenLine.unit_price)
    const writtenItemTotalMinor =
      written?.item_total === null || written?.item_total === undefined
        ? null
        : fromMedusaAmount(written.item_total)
    if (
      writtenUnitMinor !== snapshot.unit_minor ||
      writtenLine?.quantity !== snapshot.quantity ||
      writtenItemTotalMinor !== snapshot.total_minor
    ) {
      container.resolve(ContainerRegistrationKeys.LOGGER).error(
        `QUOTE_CART_PRICE_MISMATCH quote_id=${quote.id} ` +
          `expected_unit_minor=${snapshot.unit_minor} ` +
          `stored_unit_price=${String(writtenLine?.unit_price)} ` +
          `expected_quantity=${snapshot.quantity} ` +
          `stored_quantity=${String(writtenLine?.quantity)} ` +
          `expected_item_total_minor=${snapshot.total_minor} ` +
          `stored_item_total=${String(written?.item_total)}`,
      )
      conflict("CART_PRICE_MISMATCH")
    }

    await createQuoteCartLink(container, quote.id, cart.id)

    const converted = await service.markQuoteConverted({
      quote_id: quote.id,
      expected_aggregate_version: quote.aggregate_version,
      actor: input.actor,
    })

    return { cart_id: cart.id, quote: converted.quote, created: true }
  }

/* ------------------------------------------------------------------------- *
 * Quote payment (§9.7 item 2576)
 *
 * One full payment for Phase 4 v1: no deposit, no balance, no QuoteCharge. The
 * cart from item 2575 is handed to Medusa's own Payment Collection and the
 * Stripe provider, and completion is Medusa's cart-completion workflow — this
 * file never talks to Stripe, never computes a total and never writes an Order.
 * ------------------------------------------------------------------------- */

/** The Stripe provider registered with `capture: true` (§8.7.3 H9). */
export const QUOTE_STRIPE_PROVIDER_ID = "pp_stripe_stripe"

/**
 * Session states a repeat checkout may reuse. A confirmed-but-uncaptured intent
 * (`authorized`) and a captured one are both live: minting a second PaymentIntent
 * for the same cart would give the customer two secrets for one order.
 */
const REUSABLE_SESSION_STATUSES = new Set([
  "pending",
  "requires_more",
  "authorized",
  "captured",
  "pending_authorization",
])

/** The customer's own delivery details. Never a price, never a customer id. */
export type QuoteShippingAddress = {
  first_name: string
  last_name: string
  address_1: string
  address_2?: string
  city: string
  postal_code: string
  province?: string
  country_code: string
  phone?: string
}

/** The wire shape: a client may send `null` for the optional lines. */
export type QuoteShippingAddressInput = Omit<
  QuoteShippingAddress,
  "address_2" | "province" | "phone"
> & {
  address_2?: string | null
  province?: string | null
  phone?: string | null
}

/** JSON nulls are dropped so the value matches CreateAddressDTO's optional strings. */
function normaliseAddress(address: QuoteShippingAddressInput): QuoteShippingAddress {
  const out: QuoteShippingAddress = {
    first_name: address.first_name,
    last_name: address.last_name,
    address_1: address.address_1,
    city: address.city,
    postal_code: address.postal_code,
    country_code: address.country_code,
  }
  if (address.address_2) out.address_2 = address.address_2
  if (address.province) out.province = address.province
  if (address.phone) out.phone = address.phone
  return out
}

export type QuoteCheckoutRequest = {
  email?: string
  shipping_address?: QuoteShippingAddressInput
  shipping_option_id?: string
}

export type QuotePaymentCheckout = {
  cart_id: string
  payment_collection_id: string
  payment_session_id: string
  /** Stripe PaymentIntent client secret, read from the session's own data. */
  client_secret: string | null
  /** The cart's total in the region's currency, in major units (Medusa's own). */
  amount: number
  currency_code: string
  /** True only on the call that created the Payment Session. */
  created: boolean
}

type CheckoutCart = {
  id: string
  completed_at?: string | null
  email?: string | null
  currency_code: string
  total: number
  shipping_methods?: { id: string }[] | null
  payment_collection?: { id?: string } | null
}

const CHECKOUT_CART_FIELDS = [
  "id",
  "completed_at",
  "email",
  "currency_code",
  "total",
  "shipping_address.id",
  "shipping_methods.id",
  "payment_collection.id",
]

async function readCheckoutCart(
  container: MedusaContainer,
  cartId: string,
): Promise<CheckoutCart> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "cart",
    fields: CHECKOUT_CART_FIELDS,
    filters: { id: cartId },
  })
  const cart = data[0] as CheckoutCart | undefined
  if (!cart) invalid("CART_NOT_FOUND")
  return cart
}

function readClientSecret(sessionData: unknown): string | null {
  if (typeof sessionData !== "object" || sessionData === null) return null
  const candidate = (sessionData as Record<string, unknown>).client_secret
  return typeof candidate === "string" && candidate.length > 0 ? candidate : null
}

async function readPaymentCollection(
  container: MedusaContainer,
  paymentCollectionId: string,
): Promise<{
  id: string
  payment_sessions?: {
    id: string
    provider_id?: string
    status?: string
    data?: unknown
  }[]
}> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "payment_collection",
    fields: [
      "id",
      "payment_sessions.id",
      "payment_sessions.provider_id",
      "payment_sessions.status",
      "payment_sessions.data",
    ],
    filters: { id: paymentCollectionId },
  })
  const collection = data[0] as
    | { id: string; payment_sessions?: { id: string; provider_id?: string; status?: string; data?: unknown }[] }
    | undefined
  if (!collection) invalid("PAYMENT_COLLECTION_MISSING")
  return collection
}

/**
 * Ensure the cart can be paid: one shipping method priced by Medusa, a Payment
 * Collection, and one Stripe Payment Session.
 *
 * Refusal codes (stable strings the callers assert on):
 * - `QUOTE_NOT_FOUND` — missing or foreign quote (the uniform 404 of 2575);
 * - `CHECKOUT_ALREADY_COMPLETED` — this cart has already become an order;
 * - `SHIPPING_OPTION_REQUIRED` / `SHIPPING_OPTION_INVALID` — the cart's own
 *   option list is ambiguous, or the submitted id is not in it;
 * - `CHECKOUT_REGION_MISSING`, `REGION_CURRENCY_MISMATCH`,
 *   `PROVIDER_NOT_CONFIGURED` — seed/config gaps;
 * - `CART_TOTAL_INVALID` — a zero or negative total is never sent to Stripe.
 *
 * A repeat call reuses the cart, the collection and a still-live session and
 * answers the same client secret; it never creates a second PaymentIntent.
 */
export async function prepareQuotePayment(
  container: MedusaContainer,
  input: { quote_id: string; actor: QuoteActor; request: QuoteCheckoutRequest },
): Promise<QuotePaymentCheckout> {
  const base = await buildQuoteCheckout(container, {
    quote_id: input.quote_id,
    actor: input.actor,
  })

  let cart = await readCheckoutCart(container, base.cart_id)
  if (cart.completed_at) conflict("CHECKOUT_ALREADY_COMPLETED")

  const { email, shipping_address: address } = input.request
  if (email !== undefined || address !== undefined) {
    // The cart owns totals; the address is the customer's own data and email is
    // where the receipt goes. Neither moves money.
    await updateCartWorkflow(container).run({
      input: {
        id: cart.id,
        ...(email !== undefined ? { email } : {}),
        ...(address !== undefined ? { shipping_address: normaliseAddress(address) } : {}),
      },
    })
    cart = await readCheckoutCart(container, cart.id)
  }

  // Completion refuses a shippable cart without a method, and the Payment
  // Session snapshots the total — so the method is chosen before the session.
  if ((cart.shipping_methods?.length ?? 0) === 0) {
    const { result: options } = await listShippingOptionsForCartWorkflow(
      container,
    ).run({ input: { cart_id: cart.id } })
    const ids = (options ?? []).map((option: { id: string }) => option.id)

    let chosen = input.request.shipping_option_id
    if (chosen !== undefined) {
      if (!ids.includes(chosen)) conflict("SHIPPING_OPTION_INVALID")
    } else if (ids.length === 1) {
      chosen = ids[0]
    } else {
      conflict(ids.length === 0 ? "SHIPPING_OPTION_MISSING" : "SHIPPING_OPTION_REQUIRED")
    }

    await addShippingMethodToCartWorkflow(container).run({
      input: { cart_id: cart.id, options: [{ id: chosen }] },
    })
    cart = await readCheckoutCart(container, cart.id)
  }

  const region = await resolveRegion(container)
  if (!(region.payment_providers ?? []).some((p) => p?.id === QUOTE_STRIPE_PROVIDER_ID)) {
    invalid("PROVIDER_NOT_CONFIGURED")
  }

  const amount = Number(cart.total)
  if (!Number.isFinite(amount) || amount <= 0) conflict("CART_TOTAL_INVALID")

  let paymentCollectionId = cart.payment_collection?.id ?? null
  if (!paymentCollectionId) {
    const { result: collection } = await createPaymentCollectionForCartWorkflow(
      container,
    ).run({ input: { cart_id: cart.id } })
    paymentCollectionId = collection.id
  }

  const collection = await readPaymentCollection(container, paymentCollectionId)
  const existing = (collection.payment_sessions ?? []).find(
    (session) =>
      session.provider_id === QUOTE_STRIPE_PROVIDER_ID &&
      REUSABLE_SESSION_STATUSES.has(session.status ?? ""),
  )

  if (existing) {
    return {
      cart_id: cart.id,
      payment_collection_id: collection.id,
      payment_session_id: existing.id,
      client_secret: readClientSecret(existing.data),
      amount,
      currency_code: cart.currency_code,
      created: false,
    }
  }

  const quote = await resolveQuotes(container).retrieveQuoteOrThrow(base.quote.id)
  const { result: session } = await createPaymentSessionsWorkflow(container).run({
    input: {
      payment_collection_id: collection.id,
      provider_id: QUOTE_STRIPE_PROVIDER_ID,
      customer_id: quote.owner_customer_id,
    },
  })

  return {
    cart_id: cart.id,
    payment_collection_id: collection.id,
    payment_session_id: session.id,
    client_secret: readClientSecret(session.data),
    amount,
    currency_code: cart.currency_code,
    created: true,
  }
}

export type QuoteOrderSummary = {
  id: string
  display_id: number | null
  total: number
  currency_code: string
  created_at: string
}

export type QuoteOrderCompletion = {
  order: QuoteOrderSummary
  /** True only on the call that placed the order. */
  created: boolean
}

async function readOrderSummary(
  container: MedusaContainer,
  orderId: string,
): Promise<QuoteOrderSummary> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "order",
    fields: ["id", "display_id", "total", "currency_code", "created_at"],
    filters: { id: orderId },
  })
  const order = data[0] as
    | {
        id: string
        display_id?: number | null
        total: number
        currency_code: string
        created_at: string | Date
      }
    | undefined
  if (!order) conflict("ORDER_NOT_FOUND")
  return {
    id: order.id,
    display_id: order.display_id ?? null,
    // Medusa money fields arrive as a BigNumber; the wire wants a number.
    total: Number(order.total),
    currency_code: order.currency_code,
    created_at:
      order.created_at instanceof Date
        ? order.created_at.toISOString()
        : new Date(order.created_at).toISOString(),
  }
}

/** The order a completed cart became, read through Medusa's own cart link. */
async function findOrderForCart(
  container: MedusaContainer,
  cartId: string,
): Promise<string | null> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "order",
    fields: ["id", "cart.id"],
    filters: { cart: { id: cartId } },
  })
  const order = data[0] as { id?: string } | undefined
  return order?.id ?? null
}

/**
 * Complete the quote's cart into one Medusa Order (§9.7 item 2576).
 *
 * `completeCartWorkflow` is Medusa's own: it validates the cart, reserves
 * inventory, creates the order, authorizes/captures the Payment Session and
 * emits `order.placed`, and it is idempotent per cart id. This function adds the
 * quote to that: the owner gate, the single-use Quote↔Order link, and a stable
 * refusal vocabulary instead of a provider message.
 *
 * Refusal codes:
 * - `QUOTE_NOT_FOUND` — missing/foreign quote, or a customer without the link;
 * - `QUOTE_NOT_CONVERTED` — nothing was converted to a cart yet;
 * - `CART_LINK_MISSING` — a `converted` quote with no cart row;
 * - `CART_COMPLETION_IN_PROGRESS` — another request holds the cart lock;
 * - `PAYMENT_INCOMPLETE` — Medusa refused the completion (an unconfirmed card
 *   is the common cause); the provider's text is never forwarded.
 */
export async function completeQuoteCheckout(
  container: MedusaContainer,
  input: { quote_id: string; actor: QuoteActor },
): Promise<QuoteOrderCompletion> {
  const service = resolveQuotes(container)
  const quote = await service.retrieveQuoteOrThrow(input.quote_id)

  if (input.actor.kind === "customer") {
    if (input.actor.id !== quote.owner_customer_id) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, "QUOTE_NOT_FOUND")
    }
  } else if (input.actor.kind === "user") {
    if (!input.actor.roles.includes("finance") && !input.actor.roles.includes("admin")) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "FORBIDDEN_ROLE")
    }
  } else {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "FORBIDDEN_ACTOR")
  }

  // A replay: the quote already has its order. Answer it, never a second one.
  const linked = await listQuoteOrderLinks(container, quote.id)
  if (linked.length > 0) {
    return { order: await readOrderSummary(container, linked[0]!.order_id), created: false }
  }
  if (quote.status !== "converted") conflict("QUOTE_NOT_CONVERTED")

  const links = await listQuoteCartLinks(container, quote.id)
  if (links.length === 0) conflict("CART_LINK_MISSING")

  // The newest cart is the live attempt. A completed cart with no order link is
  // the narrow window where completion succeeded but the link write did not.
  let cartId: string | null = null
  for (const link of [...links].reverse()) {
    const cart = await readCheckoutCart(container, link.cart_id)
    if (!cart.completed_at) {
      cartId = cart.id
      break
    }
    const orderId = await findOrderForCart(container, cart.id)
    if (orderId) {
      await ensureQuoteOrderLink(container, quote.id, orderId)
      return { order: await readOrderSummary(container, orderId), created: false }
    }
  }
  if (!cartId) conflict("CART_LINK_MISSING")

  const workflowEngine = container.resolve(Modules.WORKFLOW_ENGINE) as {
    run: (
      id: string,
      options: { input: unknown; throwOnError: boolean },
    ) => Promise<{
      errors?: { error?: { type?: string; message?: string } }[]
      result?: { id?: string }
      transaction: { hasFinished: () => boolean }
    }>
  }
  const { errors, result, transaction } = await workflowEngine.run(
    completeCartWorkflowId,
    { input: { id: cartId }, throwOnError: false },
  )
  if (!transaction.hasFinished()) conflict("CART_COMPLETION_IN_PROGRESS")
  if (errors?.[0] || !result?.id) {
    // The provider's reason is for the log, not the customer: a card that was
    // never confirmed and an inventory failure are the same refusal here.
    const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
    logger.warn(
      `QUOTE_CHECKOUT_PAYMENT_INCOMPLETE quote_id=${quote.id} reason=${
        errors?.[0]?.error?.type ?? "unknown"
      } detail=${String(errors?.[0]?.error?.message ?? "none").slice(0, 300)}`,
    )
    conflict("PAYMENT_INCOMPLETE")
  }

  const orderId = result!.id!
  const outcome = await ensureQuoteOrderLink(container, quote.id, orderId)
  return { order: await readOrderSummary(container, orderId), created: outcome === "created" }
}
