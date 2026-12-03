import { defineLink } from "@medusajs/framework/utils"
import CustomerModule from "@medusajs/medusa/customer"

import QuotesModule from "../modules/quotes"

/**
 * One customer, many quotes — and deliberately **no** `deleteCascade`: a
 * deleted customer must not take an accepted quote and its price snapshot with
 * them (§8.7.3 G1, the commissions precedent).
 *
 * `isList` sits on the second argument, the quote side, because that is the
 * side that may hold many rows. Putting it on the customer side makes the link
 * one-to-one and a customer's *second* quote is refused with "Cannot create
 * multiple links between 'customer' and 'quotes'" — the exact bug
 * `verify:commissions` found on 2026-12-02, so it is written down here.
 *
 * The link is the authorization association; `quote.owner_customer_id` is the
 * O(1) index beside it, and both must agree on every read (§8.7.3 G2).
 */
export default defineLink(CustomerModule.linkable.customer, {
  linkable: QuotesModule.linkable.quote,
  isList: true,
})
