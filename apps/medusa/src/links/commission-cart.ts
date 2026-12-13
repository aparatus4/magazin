import { defineLink } from "@medusajs/framework/utils"
import CartModule from "@medusajs/medusa/cart"

import CommissionsModule from "../modules/commissions"

/**
 * One commission, many carts (a deposit cart, a balance cart, and any replaced
 * attempt). The link describes the aggregate only: payment authority lives on
 * the charge → Payment Collection link.
 */
export default defineLink(CommissionsModule.linkable.commission, {
  linkable: CartModule.linkable.cart,
  isList: true,
})
