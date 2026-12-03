import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { resolveCommissions } from "../../../../../../lib/commissions/container"
import { requireCustomerActor, sendCommissionError } from "../../../../../../lib/commissions/http"
import { EmptyBodySchema, parseBody } from "../../validators"

/**
 * POST /store/custom/commissions/analytics/withdraw
 *
 * The server half of the analytics consent withdrawal (D-42): detach the
 * anonymous funnel id from every commission the signed-in customer owns, so no
 * further server-side event can be attributed to them.
 *
 * The owner comes from the authenticated context and the body is empty and
 * strict — there is no id to name, and a customer cannot withdraw on someone
 * else's behalf. This route sits under the `/store/custom/commissions` matcher,
 * so it inherits the same customer authentication, exact-Origin/CSRF check,
 * token-bucket budget and body cap as the rest of the family.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { customerId } = requireCustomerActor(req)
    parseBody(EmptyBodySchema, req.body)

    const service = resolveCommissions(req.scope)
    const cleared = await service.clearAnalyticsIdsForOwner(customerId)

    res.json({ cleared })
  } catch (error) {
    sendCommissionError(res, error)
  }
}
