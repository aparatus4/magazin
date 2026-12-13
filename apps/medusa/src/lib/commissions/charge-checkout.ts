import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import {
  addToCartWorkflow,
  createCartWorkflow,
  createPaymentCollectionForCartWorkflow,
  createPaymentSessionsWorkflow,
} from "@medusajs/medusa/core-flows"
import {
  CommissionChargeSnapshotSchema,
  CommissionPriceSnapshotSchema,
  type CommissionChargePurpose,
  type CommissionPriceSnapshot,
  type CommissionStatus,
} from "@forma/contracts/commission"
import { fromMedusaAmount, toMedusaAmount } from "@forma/contracts/money"

import { COMMISSIONS_MODULE } from "../../modules/commissions"
import { hasMatchingCustomerLink } from "./customer-link"
import type CommissionsModuleService from "../../modules/commissions/service"
import type {
  CommissionActor,
  CommissionChargeRow,
  CommissionRow,
} from "../../modules/commissions/service"
import { readPaymentTruth } from "../payments/read-payment-truth"
import { resolveCommissions } from "./container"
import { snapshotSha256 } from "./snapshot"

/* ------------------------------------------------------------------------- *
 * Commission deposit/balance checkout (§9.6, §8.7.3 H3/H6/H8/H9)
 *
 * One helper owns the whole server-computed charge checkout so the deposit and
 * balance workflows cannot drift apart. It never calls Stripe directly: the
 * cart, Payment Collection and Stripe Payment Session are created through the
 * Medusa core-flows, and `CommissionCharge` keeps only Medusa identities.
 * ------------------------------------------------------------------------- */

/** The cart's region: the seed's RON region, resolved by name — never "first row". */
export const CHECKOUT_REGION_NAME = "Romania"
/** The Stripe provider registered with `capture: true` (§8.7.3 H9). */
export const STRIPE_PROVIDER_ID = "pp_stripe_stripe"

/**
 * The public storefront channel. The commission-charge product must never be
 * listed here: the Store API scopes every product listing to the channels of
 * the request's publishable key, and the storefront lists all of them, so a
 * published service product in this channel would change the `/shop` count
 * (14 products) that `test:shop` and the e2e matrix assert.
 */
export const STOREFRONT_SALES_CHANNEL_NAME = "FORMA Storefront"

/**
 * The one internal channel that owns the hidden commission-charge product
 * **and** the charge cart.
 *
 * Both sides must live in the same channel: Medusa resolves a cart's prices,
 * inventory and variant reachability through the cart's own sales channel, and
 * a checkout item priced from a channel the cart does not belong to is exactly
 * the "cart on the wrong channel returns zero products" failure mode. Since
 * the product cannot be in the storefront channel (see above), the cart joins
 * the product here instead. The channel is linked to no publishable API key,
 * so neither the product nor these carts are reachable from the storefront's
 * Store API: the checkout only hands the storefront the Stripe client secret.
 */
export const COMMISSION_CHARGE_SALES_CHANNEL_NAME = "FORMA Commissions"

/** Stable identity of the hidden, non-merchandised commission-charge product. */
export const COMMISSION_CHARGE_PRODUCT_HANDLE = "commission-charge"
export const COMMISSION_CHARGE_VARIANT_SKU = "FORMA-COMMISSION-CHARGE"

/**
 * §8.7.3 G11 floor, in RON minor units (50.00 RON).
 *
 * The commission-charge variant MUST carry a real price so a customer who adds
 * it through the native Store API — bypassing the commission checkout that
 * sets the server-computed `unit_price` — pays a safe floor instead of 0.
 * Portrait pricing is still open (Section 3, decision 2), so this is the
 * documented provisional floor; replace it when that decision lands.
 */
export const COMMISSION_CHARGE_MINIMUM_MINOR = 5000

export type ChargeCheckoutResult = {
  charge_id: string | null
  cart_id: string | null
  payment_collection_id: string | null
  payment_session_id: string | null
  /** Stripe PaymentIntent client secret (`pi_…_secret_…`) for the storefront. */
  client_secret: string | null
  amount_minor: number
  currency_code: string
  /** True only on the call that created the charge and its checkout. */
  created: boolean
  reason: "CREATED" | "REPLAY" | "NO_BALANCE_DUE"
}

export type ChargeCheckoutPolicy = {
  purpose: CommissionChargePurpose
  /** The lifecycle status a checkout call requires (D1). */
  required_status: CommissionStatus
  /** Stable refusal code when the commission is not in that status. */
  not_payable_code: string
}

/** D1: the deposit checkout exists only once staff moved the quote forward. */
export const DEPOSIT_CHECKOUT_POLICY: ChargeCheckoutPolicy = {
  purpose: "deposit",
  required_status: "deposit_pending",
  not_payable_code: "QUOTE_NOT_PAYABLE",
}

/** D1: the balance checkout exists only once staff moved `finishing` forward. */
export const BALANCE_CHECKOUT_POLICY: ChargeCheckoutPolicy = {
  purpose: "balance",
  required_status: "balance_pending",
  not_payable_code: "BALANCE_NOT_PAYABLE",
}

function conflict(code: string): never {
  throw new MedusaError(MedusaError.Types.CONFLICT, code)
}

function notAllowed(code: string): never {
  throw new MedusaError(MedusaError.Types.NOT_ALLOWED, code)
}

function notFound(code: string): never {
  throw new MedusaError(MedusaError.Types.NOT_FOUND, code)
}

/**
 * The stored price snapshot is the only pricing authority. It must exist,
 * validate, and still hash to the digest recorded on the commission row —
 * the currency on the row (never an input) is what the charge will use.
 */
function guardPricingSnapshot(commission: CommissionRow): CommissionPriceSnapshot {
  if (
    !commission.pricing_snapshot ||
    !commission.snapshot_sha256 ||
    !commission.currency_code ||
    !commission.pricing_version
  ) {
    conflict("PRICE_NOT_SET")
  }
  const parsed = CommissionPriceSnapshotSchema.safeParse(commission.pricing_snapshot)
  if (!parsed.success || parsed.data.pricing_version !== commission.pricing_version) {
    conflict("SNAPSHOT_TAMPERED")
  }
  if (snapshotSha256(parsed.data) !== commission.snapshot_sha256) {
    conflict("SNAPSHOT_TAMPERED")
  }
  if (parsed.data.currency_code !== commission.currency_code) {
    conflict("PRICE_DRIFT")
  }
  return parsed.data
}

/** Deposit amount: the approved split's deposit, which must be positive. */
function depositAmount(snapshot: CommissionPriceSnapshot): number {
  if (snapshot.deposit_minor <= 0) conflict("NO_DEPOSIT_DUE")
  return snapshot.deposit_minor
}

/**
 * Balance amount (§8.7.3 H8): the deposit must be captured and settled on the
 * charge row, then the remaining balance is recomputed from the approved total
 * minus the net captured amount re-read through every linked Payment
 * Collection. A zero snapshot balance short-circuits with `NO_BALANCE_DUE`
 * (D2) — no charge, no cart, no Stripe session.
 */
async function balanceAmount(
  container: MedusaContainer,
  service: CommissionsModuleService,
  commission: CommissionRow,
  snapshot: CommissionPriceSnapshot
): Promise<{ amount_minor: number } | { reason: "NO_BALANCE_DUE" }> {
  const deposit = await service.retrieveActiveCharge(commission.id, "deposit")
  if (
    !deposit ||
    deposit.status !== "captured" ||
    deposit.payment_hold ||
    deposit.disputed_at ||
    !deposit.payment_collection_id ||
    deposit.amount_captured_minor !== deposit.amount_minor
  ) {
    conflict("DEPOSIT_NOT_CAPTURED")
  }
  if (deposit.pricing_version !== snapshot.pricing_version) conflict("PRICE_DRIFT")

  if (snapshot.balance_minor === 0) {
    // D2: nothing is due. Re-assert the invariant the price set promised.
    if (snapshot.deposit_minor !== snapshot.total_minor) conflict("PRICE_DRIFT")
    return { reason: "NO_BALANCE_DUE" }
  }

  // Recompute from Medusa payment truth (§8.7.3 H4), never from the row.
  //
  // The active balance charge is excluded: what the customer still owes for the
  // balance is the question this function answers, so that charge's own capture
  // cannot be one of its inputs. Counting it made the one replay that matters —
  // the reload or double-click right after paying — subtract the payment and
  // answer PRICE_DRIFT instead of handing back the existing session (D3).
  const charges = await service.listChargesFor(commission.id)
  const activeBalance = await service.retrieveActiveCharge(commission.id, "balance")
  let netCaptured = 0
  for (const charge of charges) {
    if (!charge.payment_collection_id) continue
    if (activeBalance && charge.id === activeBalance.id) continue
    const truth = await readPaymentTruth(container, charge.payment_collection_id)
    if (!truth) conflict("DEPOSIT_NOT_CAPTURED")
    // Medusa's collection totals are major units; the approved split is bani.
    netCaptured += fromMedusaAmount(
      truth.totals.captured_amount - truth.totals.refunded_amount
    )
  }
  const remaining = snapshot.total_minor - netCaptured
  // Any disagreement with the approved split — an un-captured or refunded
  // deposit, or an over-capture — is a price drift finance must resolve.
  if (remaining !== snapshot.balance_minor) conflict("PRICE_DRIFT")
  return { amount_minor: remaining }
}

/** Extract the provider's PaymentIntent client secret from session data. */
function readClientSecret(sessionData: unknown): string | null {
  if (typeof sessionData !== "object" || sessionData === null) return null
  const candidate = (sessionData as Record<string, unknown>).client_secret
  return typeof candidate === "string" && candidate.length > 0 ? candidate : null
}

type CheckoutScope = {
  commission: CommissionRow
  charge: CommissionChargeRow
  amountMinor: number
  policy: ChargeCheckoutPolicy
}

/** Resolve the region by name and confirm its currency is the charge's. */
async function resolveRegion(
  container: MedusaContainer,
  currencyCode: string
): Promise<{ id: string; currency_code: string }> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "region",
    fields: ["id", "name", "currency_code", "payment_providers.id"],
    filters: { name: CHECKOUT_REGION_NAME },
  })
  const region = data[0]
  if (!region) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "CHECKOUT_REGION_MISSING")
  }
  if (region.currency_code !== currencyCode) conflict("REGION_CURRENCY_MISMATCH")
  if (!(region.payment_providers ?? []).some((p) => p?.id === STRIPE_PROVIDER_ID)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "PROVIDER_NOT_CONFIGURED")
  }
  return region
}

/**
 * Resolve the internal commission-charge sales channel by name (never the
 * first row). The cart is created here, the same channel the hidden variant
 * lives in, so the line item is reachable and priced in the cart's channel.
 */
async function resolveSalesChannel(container: MedusaContainer): Promise<{ id: string }> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "sales_channel",
    fields: ["id", "name"],
    filters: { name: COMMISSION_CHARGE_SALES_CHANNEL_NAME },
  })
  const channel = data[0]
  if (!channel) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "CHECKOUT_CHANNEL_MISSING")
  }
  return channel
}

/**
 * Resolve the hidden commission-charge variant the line item will price, and
 * refuse it unless it is offered in the cart's sales channel: a variant the
 * cart's channel does not carry is a seed/config drift, not a charge.
 */
async function resolveChargeVariant(
  container: MedusaContainer,
  salesChannelId: string
): Promise<{ id: string }> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "product",
    fields: [
      "id",
      "handle",
      "variants.id",
      "variants.sku",
      "sales_channels.id",
    ],
    filters: { handle: COMMISSION_CHARGE_PRODUCT_HANDLE },
  })
  const product = data[0]
  const variant = product?.variants?.find(
    (candidate: { sku?: string | null }) =>
      candidate.sku === COMMISSION_CHARGE_VARIANT_SKU
  )
  if (!variant) {
    // The seed must run before the first commission checkout exists.
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "CHARGE_VARIANT_MISSING")
  }
  const channels = (product?.sales_channels ?? []) as { id?: string }[]
  if (!channels.some((channel) => channel?.id === salesChannelId)) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "CHARGE_VARIANT_NOT_IN_CHANNEL"
    )
  }
  return { id: variant.id }
}

/**
 * Build the Medusa checkout for a charge: cart for the commission owner in
 * the internal commission-charge channel and the RON region, ONE line item on
 * the hidden variant at the server-computed amount (custom `unit_price`,
 * tax-inclusive, never requiring shipping), then the Payment Collection and
 * the Stripe session.
 *
 * Each core-flow runs as its own flow execution, exactly as Medusa's own Store
 * routes chain them across requests; the idempotency that matters is the
 * one-active-charge index plus the resume/replay handling around this builder.
 */
async function buildCheckout(
  container: MedusaContainer,
  scope: CheckoutScope
): Promise<{
  cart_id: string
  payment_collection_id: string
  payment_session_id: string
  client_secret: string | null
}> {
  const { commission, charge, amountMinor, policy } = scope

  const [region, channel] = await Promise.all([
    resolveRegion(container, charge.currency_code),
    resolveSalesChannel(container),
  ])
  const variant = await resolveChargeVariant(container, channel.id)

  // The cart belongs to the commission owner; the currency comes from the
  // commission row. Items are added separately so the line item's custom
  // pricing is prepared by Medusa's own addToCart path.
  const { result: cart } = await createCartWorkflow(container).run({
    input: {
      region_id: region.id,
      sales_channel_id: channel.id,
      customer_id: commission.owner_customer_id,
      currency_code: charge.currency_code,
      metadata: { commission_id: commission.id, purpose: policy.purpose },
    },
  })

  await addToCartWorkflow(container).run({
    input: {
      cart_id: cart.id,
      items: [
        {
          variant_id: variant.id,
          quantity: 1,
          // Medusa's sanctioned custom item pricing: the server-computed
          // charge amount is the line item's real unit price — converted at the
          // ONE RON boundary (`amountMinor` is bani, Medusa stores lei).
          unit_price: toMedusaAmount(amountMinor),
          // The region's prices are tax-inclusive; without this the 21% VAT
          // would be added on top of the charge instead of inside it.
          is_tax_inclusive: true,
          // A non-merchandised charge never demands a shipping option.
          requires_shipping: false,
          metadata: {
            commission_id: commission.id,
            purpose: policy.purpose,
            charge_id: charge.id,
          },
        },
      ],
    },
  })

  const { result: collection } = await createPaymentCollectionForCartWorkflow(
    container
  ).run({ input: { cart_id: cart.id } })

  const { result: session } = await createPaymentSessionsWorkflow(container).run({
    input: {
      payment_collection_id: collection.id,
      provider_id: STRIPE_PROVIDER_ID,
      customer_id: commission.owner_customer_id,
    },
  })

  return {
    cart_id: cart.id,
    payment_collection_id: collection.id,
    payment_session_id: session.id,
    client_secret: readClientSecret(session.data),
  }
}

/**
 * Idempotent replay (D3): the charge already carries its Payment Collection,
 * so return the recorded identities, resolving the aggregate cart through the
 * collection's native cart link and the client secret from the stored session.
 */
async function replayCheckout(
  container: MedusaContainer,
  charge: CommissionChargeRow,
  amountMinor: number
): Promise<ChargeCheckoutResult> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const collectionId = charge.payment_collection_id!

  // Primary: the collection's native 1:1 cart link. Fallback: the link rows.
  let cartId: string | null = null
  try {
    const { data } = await query.graph({
      entity: "payment_collection",
      fields: ["id", "cart.id"],
      filters: { id: collectionId },
    })
    cartId = data[0]?.cart?.id ?? null
  } catch {
    cartId = null
  }
  if (!cartId) {
    const link = container.resolve(ContainerRegistrationKeys.LINK)
    const rows = (await link.list({
      cart: { cart_id: undefined },
      payment: { payment_collection_id: collectionId },
    })) as { cart_id?: string }[]
    cartId = rows.find((row) => row.cart_id)?.cart_id ?? null
  }
  if (!cartId) conflict("CART_LINK_MISSING")

  let clientSecret: string | null = null
  if (charge.payment_session_id) {
    const { data } = await query.graph({
      entity: "payment_collection",
      fields: ["id", "payment_sessions.id", "payment_sessions.data"],
      filters: { id: collectionId },
    })
    const session = (data[0]?.payment_sessions ?? []).find(
      (candidate) => candidate?.id === charge.payment_session_id
    )
    clientSecret = readClientSecret(session?.data)
  }

  return {
    charge_id: charge.id,
    cart_id: cartId,
    payment_collection_id: collectionId,
    payment_session_id: charge.payment_session_id,
    client_secret: clientSecret,
    amount_minor: amountMinor,
    currency_code: charge.currency_code,
    created: false,
    reason: "REPLAY",
  }
}

/**
 * The two Module Links a checkout owns (§8.7.3 H3): Charge ↔ Payment
 * Collection — the charge's **only** payment-side anchor — and Commission ↔
 * Cart, which describes the aggregate. Never Charge↔Cart or Charge↔Order.
 */
async function writeCheckoutLinks(
  container: MedusaContainer,
  commission: CommissionRow,
  charge: CommissionChargeRow,
  built: { cart_id: string; payment_collection_id: string }
): Promise<void> {
  const link = container.resolve(ContainerRegistrationKeys.LINK)
  await link.create({
    [COMMISSIONS_MODULE]: { commission_charge_id: charge.id },
    payment: { payment_collection_id: built.payment_collection_id },
  })
  await link.create({
    [COMMISSIONS_MODULE]: { commission_id: commission.id },
    cart: { cart_id: built.cart_id },
  })
}

/**
 * Create (or idempotently return) the deposit/balance checkout for one
 * commission: the CommissionCharge, the cart with the hidden commission-charge
 * line item, the Payment Collection, and the Stripe Payment Session — with the
 * Charge↔Payment Collection Module Link as the charge's only payment anchor
 * and the Commission↔Cart link describing the aggregate.
 *
 * Refusal codes (stable strings the callers assert on):
 * - `COMMISSION_NOT_FOUND` — missing commission, or a customer that does not
 *   own it (a uniform 404 for foreign ids);
 * - `FORBIDDEN_ACTOR` / `FORBIDDEN_ROLE` — system/worker actors, or staff
 *   without finance|admin;
 * - `QUOTE_NOT_PAYABLE` / `BALANCE_NOT_PAYABLE` — the lifecycle status a
 *   checkout requires is not set (D1);
 * - `PRICE_NOT_SET`, `SNAPSHOT_TAMPERED` — no price snapshot, or one that no
 *   longer matches its recorded digest;
 * - `NO_DEPOSIT_DUE` — the approved split has no deposit to collect;
 * - `DEPOSIT_NOT_CAPTURED` — the balance requires a captured, settled,
 *   un-held deposit charge;
 * - `PRICE_DRIFT` — snapshot/row currency disagreement, an active charge for a
 *   different amount or pricing version, or a recomputed balance that no
 *   longer matches the approved split;
 * - `CHARGE_VARIANT_MISSING`, `CHECKOUT_REGION_MISSING`, `CHECKOUT_CHANNEL_MISSING`,
 *   `REGION_CURRENCY_MISMATCH`, `PROVIDER_NOT_CONFIGURED` — seed/config gaps.
 *
 * There is deliberately no compensation: a failure after the charge row exists
 * leaves it in `requires_payment` with no collection, which a repeat call
 * resumes and the reconciler can see — never a silently rolled-back charge
 * (§8.7.3 non-negotiable 10).
 */
export async function runChargeCheckout(
  container: MedusaContainer,
  input: { commission_id: string; actor: CommissionActor },
  policy: ChargeCheckoutPolicy
): Promise<ChargeCheckoutResult> {
  const service = resolveCommissions(container)

  // Ownership: a customer sees only its own commission; staff need authority.
  const commission = await service.retrieveCommissionOrThrow(input.commission_id)
  if (input.actor.kind === "customer") {
    if (input.actor.id !== commission.owner_customer_id) {
      notFound("COMMISSION_NOT_FOUND")
    }
    if (!(await hasMatchingCustomerLink(container, commission))) {
      notFound("COMMISSION_NOT_FOUND")
    }
  } else if (input.actor.kind === "user") {
    if (
      !input.actor.roles.includes("finance") &&
      !input.actor.roles.includes("admin")
    ) {
      notAllowed("FORBIDDEN_ROLE")
    }
  } else {
    // A checkout is a browser/staff action; the system never mints one.
    notAllowed("FORBIDDEN_ACTOR")
  }

  // D1: the lifecycle status is a hard precondition, never a side effect —
  // this workflow performs no commission transition.
  if (commission.status !== policy.required_status) {
    conflict(policy.not_payable_code)
  }

  const snapshot = guardPricingSnapshot(commission)

  const decision =
    policy.purpose === "deposit"
      ? { amount_minor: depositAmount(snapshot) }
      : await balanceAmount(container, service, commission, snapshot)

  if ("reason" in decision) {
    // D2: zero balance due — no charge, no cart, no Stripe session.
    return {
      charge_id: null,
      cart_id: null,
      payment_collection_id: null,
      payment_session_id: null,
      client_secret: null,
      amount_minor: 0,
      currency_code: snapshot.currency_code,
      created: false,
      reason: "NO_BALANCE_DUE",
    }
  }
  const amountMinor = decision.amount_minor

  // D3/H6: one active charge per purpose. A repeat call is a replay; an
  // active charge for a different amount or pricing version is a drift.
  const existing = await service.retrieveActiveCharge(commission.id, policy.purpose)
  if (existing) {
    if (
      existing.amount_minor !== amountMinor ||
      existing.pricing_version !== snapshot.pricing_version
    ) {
      conflict("PRICE_DRIFT")
    }
    if (existing.payment_collection_id) {
      return await replayCheckout(container, existing, amountMinor)
    }
    // Partial state from an earlier failed attempt: finish building the
    // checkout around the existing charge instead of creating a second one.
    const built = await buildCheckout(container, {
      commission,
      charge: existing,
      amountMinor,
      policy,
    })
    await service.attachChargePaymentCollection({
      charge_id: existing.id,
      payment_collection_id: built.payment_collection_id,
      payment_session_id: built.payment_session_id,
    })
    await writeCheckoutLinks(container, commission, existing, built)
    return {
      charge_id: existing.id,
      ...built,
      amount_minor: amountMinor,
      currency_code: existing.currency_code,
      created: false,
      reason: "REPLAY",
    }
  }

  // Build and validate the charge snapshot, then hash it (§9.6): the charge
  // stores the strict JSON snapshot and its own digest.
  const parsedSnapshot = CommissionChargeSnapshotSchema.safeParse({
    schema_version: 1,
    commission_id: commission.id,
    purpose: policy.purpose,
    amount_minor: amountMinor,
    currency_code: snapshot.currency_code,
    pricing_version: snapshot.pricing_version,
    commission_snapshot_sha256: commission.snapshot_sha256,
    commission_aggregate_version_at_creation: commission.aggregate_version,
  })
  if (!parsedSnapshot.success) conflict("CHARGE_SNAPSHOT_INVALID")

  const charge = await service.createCommissionCharge({
    commission_id: commission.id,
    purpose: policy.purpose,
    amount_minor: amountMinor,
    currency_code: snapshot.currency_code,
    pricing_version: snapshot.pricing_version,
    pricing_snapshot: parsedSnapshot.data,
    snapshot_sha256: snapshotSha256(parsedSnapshot.data),
    commission_aggregate_version_at_creation: commission.aggregate_version,
  })

  const built = await buildCheckout(container, {
    commission,
    charge,
    amountMinor,
    policy,
  })

  // Record the Medusa payment identities on the charge: `requires_payment`
  // moves to `processing`, the state the reconciler and the capture claim
  // expect for an open checkout.
  await service.attachChargePaymentCollection({
    charge_id: charge.id,
    payment_collection_id: built.payment_collection_id,
    payment_session_id: built.payment_session_id,
  })
  await writeCheckoutLinks(container, commission, charge, built)

  return {
    charge_id: charge.id,
    ...built,
    amount_minor: amountMinor,
    currency_code: charge.currency_code,
    created: true,
    reason: "CREATED",
  }
}
