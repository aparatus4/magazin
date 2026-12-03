import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { toQuoteDto } from "../../../../lib/quotes/dto"
import {
  idempotencyKeyFrom,
  requireQuoteCustomerActor,
  sendQuoteError,
} from "../../../../lib/quotes/http"
import { assertTurnstileForCreation } from "../../../../lib/security/turnstile-guard"
import { createQuoteWorkflow } from "../../../../workflows/quotes/create-quote"
import { CreateQuoteBodySchema, parseBody } from "./validators"

/**
 * POST /store/custom/quotes — open a quote.
 *
 * Ownership comes from the request context, never the body; the workflow is the
 * only writer. The response is the same safe DTO the detail route returns, so
 * the storefront has one shape for a quote everywhere.
 *
 * The price book is not approved yet (item 2573), so a created quote lands in
 * `draft` with no price and the estimate step deliberately prices nothing. The
 * route does not invent one.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor, customerId } = requireQuoteCustomerActor(req)
    const parsed = parseBody(CreateQuoteBodySchema, req.body)

    // A brand-new account must solve a challenge before it can start a quote
    // (§8.7.3 I). The token is a body field but never reaches the workflow.
    const { turnstile_token: turnstileToken, ...input } = parsed
    await assertTurnstileForCreation({
      container: req.scope,
      customerId,
      token: turnstileToken ?? null,
      remoteIp: req.ip ?? null,
    })

    const { result } = await createQuoteWorkflow(req.scope).run({
      input: {
        ...input,
        owner_customer_id: customerId,
        actor,
        // Stored on the row; the middleware has already replayed a duplicate.
        idempotency_key: idempotencyKeyFrom(req),
      },
    })

    res.status(201).json({ quote: toQuoteDto(result.quote, [], [], null) })
  } catch (error) {
    sendQuoteError(res, error)
  }
}
