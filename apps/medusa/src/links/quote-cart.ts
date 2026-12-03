import { defineLink } from "@medusajs/framework/utils"
import CartModule from "@medusajs/medusa/cart"

import QuotesModule from "../modules/quotes"

/**
 * One quote, more than one checkout attempt.
 *
 * The plan's v1 cardinality is "one current checkout Cart", and that is a
 * *workflow* property: the conversion step reuses the quote's cart while it is
 * still open and replaces it when it is not. Modelling the link as one-to-one
 * would make a customer who abandoned a cart unable to ever check out — the
 * second link is refused outright — so the link allows replacement and the
 * current attempt is the newest row. Commissions reached the same conclusion
 * for deposits and balances (2026-12-02).
 *
 * The link describes the aggregate only. Payment authority is the native
 * PaymentCollection → Cart link, never a link from the quote (§8.7.3 H3).
 */
export default defineLink(QuotesModule.linkable.quote, {
  linkable: CartModule.linkable.cart,
  isList: true,
})
