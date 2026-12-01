import { defineLink } from "@medusajs/framework/utils"
import CustomerModule from "@medusajs/medusa/customer"

import CommissionsModule from "../modules/commissions"

/**
 * One customer, many commissions — and deliberately **no** `deleteCascade`:
 * a deleted customer must not take the financial record with them (§8.7.3 G1,
 * T-23).
 *
 * The link is the authorization association; `commission.owner_customer_id` is
 * the O(1) index next to it. Both must agree (§8.7.3 G2).
 */
export default defineLink(
  { linkable: CustomerModule.linkable.customer, isList: true },
  CommissionsModule.linkable.commission
)
