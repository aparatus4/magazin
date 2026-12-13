import { defineLink } from "@medusajs/framework/utils"
import OrderModule from "@medusajs/medusa/order"

import QuotesModule from "../modules/quotes"

/**
 * One accepted quote, one order — and no `deleteCascade`: the order is the
 * accounting record and outlives every other row here.
 *
 * Unlike the cart link this one is **not** `isList`. A quote is converted once:
 * a second order for the same quote means the conversion ran twice against a
 * stale acceptance, and the link must refuse rather than let the trail hold two
 * answers. `/store/custom/quotes/:id/accept` and the order link are therefore
 * a single-use pair, and a re-run of cart completion finds the existing link
 * instead of creating a new one.
 */
export default defineLink(QuotesModule.linkable.quote, {
  linkable: OrderModule.linkable.order,
})
