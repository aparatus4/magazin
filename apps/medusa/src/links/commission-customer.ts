import { defineLink } from "@medusajs/framework/utils"
import CustomerModule from "@medusajs/medusa/customer"

import CommissionsModule from "../modules/commissions"

/**
 * One customer, many commissions — and deliberately **no** `deleteCascade`:
 * a deleted customer must not take the financial record with them (§8.7.3 G1,
 * T-23).
 *
 * `isList` sits on the second argument, which is the side that may hold many
 * rows (the same shape as `commission-cart.ts`). Putting it on the customer
 * side made the link one-to-one: a second commission for the same customer was
 * refused with "Cannot create multiple links between 'customer' and
 * 'commissions'" — found by `verify:commissions` on 2026-12-02.
 *
 * The link is the authorization association; `commission.owner_customer_id` is
 * the O(1) index next to it. Both must agree (§8.7.3 G2).
 */
export default defineLink(CustomerModule.linkable.customer, {
  linkable: CommissionsModule.linkable.commission,
  isList: true,
})
