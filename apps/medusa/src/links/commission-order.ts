import { defineLink } from "@medusajs/framework/utils"
import OrderModule from "@medusajs/medusa/order"

import CommissionsModule from "../modules/commissions"

/**
 * One commission, many orders (the deposit order and the balance order).
 * No `deleteCascade`: the accounting record survives customer or order changes.
 * Like the cart link, this is descriptive — the charge's Payment Collection is
 * the payment anchor (§8.7.3 H3).
 */
export default defineLink(CommissionsModule.linkable.commission, {
  linkable: OrderModule.linkable.order,
  isList: true,
})
