import type { MedusaRequest } from "@medusajs/framework/http"
import type { MedusaContainer } from "@medusajs/framework/types"
import { MedusaError } from "@medusajs/framework/utils"

import { sendCommissionError } from "../commissions/http"
import { isIdempotencyKey } from "../security/policy"
import { resolveQuotes } from "./container"
import { hasMatchingQuoteCustomerLink } from "./links"
import type { QuoteRow } from "../../modules/quotes/service"

/**
 * The one error boundary every customer quote route shares.
 *
 * It is the commission family's mapper, deliberately not a second copy: two
 * copies of a status table drift, and the stable `{ type, code, message }`
 * contract is what a client asserts on. `sendQuoteError` exists as its own name
 * so a future divergence has one obvious home.
 */
export const sendQuoteError = sendCommissionError

/**
 * The uniform 404 for a missing quote and a foreign one. The text is the code,
 * so a caller cannot tell the two apart in either status or body.
 */
export function quoteNotFound(): never {
  throw new MedusaError(MedusaError.Types.NOT_FOUND, "QUOTE_NOT_FOUND")
}

/**
 * Owner gate for every customer quote route (§8.7.3 G2): the row's own
 * `owner_customer_id`, exactly one live Quote↔Customer link, and that link
 * naming the same owner. A missing row, a dismissed link and another customer's
 * quote all answer the same coded 404.
 */
export async function retrieveOwnedQuote(
  container: MedusaContainer,
  quoteId: string,
  customerId: string,
): Promise<QuoteRow> {
  const quote = await resolveQuotes(container).retrieveQuoteOrThrow(quoteId)
  if (quote.owner_customer_id !== customerId) quoteNotFound()
  if (!(await hasMatchingQuoteCustomerLink(container, quote))) quoteNotFound()
  return quote
}

/**
 * The `Idempotency-Key` header, when it is the shape the storefront issues.
 *
 * The middleware has already replayed or refused a duplicate before the handler
 * runs; this value is only what the create workflow stores on the row (its
 * partial unique index makes a lost middleware claim harmless). An invalid key
 * is ignored rather than trusted.
 */
export function idempotencyKeyFrom(req: MedusaRequest): string | null {
  const raw = req.get?.("idempotency-key")
  return typeof raw === "string" && isIdempotencyKey(raw) ? raw : null
}

/** Re-exported under the quote family's name; the actor rule is identical. */
export { requireCustomerActor as requireQuoteCustomerActor } from "../commissions/http"

export type QuoteStoreRequest = MedusaRequest & {
  auth_context?: { actor_id?: unknown; actor_type?: unknown }
}
