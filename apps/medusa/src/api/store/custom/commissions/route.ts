import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"

import { resolveCommissions } from "../../../../lib/commissions/container"
import { toCommissionDto, toCommissionSummary } from "../../../../lib/commissions/dto"
import {
  requireCustomerActor,
  sendCommissionError,
} from "../../../../lib/commissions/http"
import { assertTurnstileForCreation } from "../../../../lib/security/turnstile-guard"
import { createCommissionWorkflow } from "../../../../workflows/commissions/create-commission"
import { CreateCommissionBodySchema, StoreListQuerySchema, parseBody, parseQuery } from "./validators"

/**
 * GET /store/custom/commissions — the signed-in customer's own commissions.
 *
 * Narrower than the detail DTO on purpose: one row each, newest first, no
 * assets/events/charges. The scope is the session customer, so there is no
 * query parameter that can widen it.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { customerId } = requireCustomerActor(req)
    const query = parseQuery(StoreListQuerySchema, req.query)

    const service = resolveCommissions(req.scope)
    const { commissions, count } = await service.listCommissionsForOwner(customerId, {
      limit: query.limit,
      offset: query.offset,
    })

    res.json({
      commissions: commissions.map(toCommissionSummary),
      count,
      limit: query.limit ?? 20,
      offset: query.offset ?? 0,
    })
  } catch (error) {
    sendCommissionError(res, error)
  }
}

/**
 * POST /store/custom/commissions — start a brief.
 *
 * Ownership comes from the request context, never the body; the workflow is the
 * only writer. The response is the same safe DTO the detail route returns, so
 * the storefront has one shape for a commission everywhere.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor, customerId } = requireCustomerActor(req)
    const parsed = parseBody(CreateCommissionBodySchema, req.body)

    // A brand-new account must solve a challenge before it can start a brief
    // (§8.7.3 I). The token is a body field but never reaches the workflow.
    const { turnstile_token: turnstileToken, ...brief } = parsed
    await assertTurnstileForCreation({
      container: req.scope,
      customerId,
      token: turnstileToken ?? null,
      remoteIp: req.ip ?? null,
    })

    // The create workflow records the accepted consent version, so a brief
    // without the block would fail deeper in with no actionable message.
    if (!brief.source_photo_consent) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Invalid request body: source_photo_consent: required to start a commission"
      )
    }

    const { result } = await createCommissionWorkflow(req.scope).run({
      input: { ...brief, owner_customer_id: customerId, actor },
    })

    const service = resolveCommissions(req.scope)
    const [assets, events, charges] = await Promise.all([
      service.listAssets(result.id),
      service.listCommissionEventsFor(result.id),
      service.listChargesFor(result.id),
    ])

    res.status(201).json({ commission: toCommissionDto(result, assets, events, charges) })
  } catch (error) {
    sendCommissionError(res, error)
  }
}
