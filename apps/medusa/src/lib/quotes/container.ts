import type { MedusaContainer } from "@medusajs/framework/types"

import { QUOTES_MODULE } from "../../modules/quotes"
import type QuotesModuleService from "../../modules/quotes/service"

/**
 * Resolve the quotes service with its real type.
 *
 * `container.resolve` types custom modules as `unknown`; every workflow, job
 * and subscriber goes through here so a method rename breaks the typecheck
 * instead of failing at runtime in a money path (the commissions precedent).
 */
export function resolveQuotes(container: MedusaContainer): QuotesModuleService {
  return container.resolve(QUOTES_MODULE) as QuotesModuleService
}
