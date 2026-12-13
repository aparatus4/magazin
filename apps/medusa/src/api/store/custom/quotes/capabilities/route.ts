import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { readQuoteCapabilities } from "../../../../../lib/quotes/capabilities"
import {
  requireQuoteCustomerActor,
  sendQuoteError,
} from "../../../../../lib/quotes/http"

/**
 * GET /store/custom/quotes/capabilities — the menu a customer may order from.
 *
 * The document is server-owned configuration (§9.7 item 2555, D-46): the
 * processes, each process's materials and finishes, the build envelope and the
 * ranges of the two priced knobs. The start form must not invent an option, and
 * it must not read the menu from the browser's idea of what is for sale, so the
 * same strict schema that validates the environment is served here.
 *
 * It sits inside the customer family because the family matcher requires a
 * session. The menu is not a secret — one rule for the whole surface is easier
 * to keep true than an exception, and the form is only reachable once signed in
 * (`POST` on the collection needs a customer anyway).
 */
export async function GET(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    requireQuoteCustomerActor(req)
    res.json({ capabilities: readQuoteCapabilities() })
  } catch (error) {
    sendQuoteError(res, error)
  }
}
