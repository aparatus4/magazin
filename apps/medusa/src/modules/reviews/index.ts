import { Module } from "@medusajs/framework/utils"

import ReviewsModuleService from "./service"

export const REVIEWS_MODULE = "reviews"

/**
 * FORMA verified reviews (§5.3 "Review module", §9.8 item 6).
 *
 * One table, and one rule the module owns: a review exists because an eligible
 * order line item exists, and only a staff decision publishes it. The route
 * proves eligibility from the Order module; the module proves uniqueness,
 * moderation and the aggregate arithmetic. Neither accepts a `verified` flag
 * from a caller.
 */
export default Module(REVIEWS_MODULE, {
  service: ReviewsModuleService,
})
