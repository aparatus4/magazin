import type { MedusaContainer } from "@medusajs/framework/types"

import type ReviewsModuleService from "../../modules/reviews/service"

/**
 * `container.resolve` erases the module's type, so every call site goes through
 * this one helper instead of casting inline. The name matches the module's
 * registration in `medusa-config.ts`.
 */
export const REVIEWS_MODULE = "reviews"

export function resolveReviews(container: MedusaContainer): ReviewsModuleService {
  return container.resolve(REVIEWS_MODULE) as ReviewsModuleService
}
