import { defineLink } from "@medusajs/framework/utils"
import PaymentModule from "@medusajs/medusa/payment"

import CommissionsModule from "../modules/commissions"

/**
 * The charge's **only** payment-side anchor: one charge to one Payment
 * Collection, exactly once. The collection's own native links to Cart and Order
 * are how payment truth is traversed; never link a charge to a cart or an order
 * directly (§8.7.3 G1/H3).
 *
 * Uniqueness here is a security property: a second collection for the same
 * charge would make "which payment paid this deposit?" ambiguous.
 */
export default defineLink(
  CommissionsModule.linkable.commissionCharge,
  PaymentModule.linkable.paymentCollection
)
