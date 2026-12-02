import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { requireCustomerActor, sendCommissionError } from "../../../../../../../lib/commissions/http"
import { createUploadIntentWorkflow } from "../../../../../../../workflows/commissions/create-upload-intent"
import { parseBody, UploadIntentBodySchema } from "../../../validators"

/**
 * POST /store/custom/commissions/:id/assets/upload-intents
 *
 * The consent block is split off the request: it is recorded on the asset, while
 * `request` carries only the intent itself. Ownership and the upload-status
 * guard live in `assertUploadAllowed`, inside the workflow.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor } = requireCustomerActor(req)
    const parsed = parseBody(UploadIntentBodySchema, req.body)
    const { source_photo_consent, marketing_consent, ...request } = parsed

    const { result } = await createUploadIntentWorkflow(req.scope).run({
      input: {
        commission_id: req.params.id,
        actor,
        request,
        source_photo_consent,
        marketing_consent,
      },
    })

    res.status(201).json({ asset: result.asset, upload_intent: result.intent })
  } catch (error) {
    sendCommissionError(res, error)
  }
}
