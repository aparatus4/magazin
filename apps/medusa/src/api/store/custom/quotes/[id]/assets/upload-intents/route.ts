import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { toQuoteAssetDto } from "../../../../../../../lib/quotes/dto"
import {
  requireQuoteCustomerActor,
  sendQuoteError,
} from "../../../../../../../lib/quotes/http"
import { createQuoteUploadIntentWorkflow } from "../../../../../../../workflows/quotes/create-upload-intent"
import { parseBody, UploadIntentBodySchema } from "../../../validators"

/**
 * POST /store/custom/quotes/:id/assets/upload-intents
 *
 * Reserves one upload and signs exactly one conditional PUT. The browser
 * chooses neither the bucket, the key, the content type nor the revision, and
 * the extension must be one the quote's own process accepts. Ownership and the
 * replaceable-status guard live in the workflow.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor } = requireQuoteCustomerActor(req)
    const parsed = parseBody(UploadIntentBodySchema, req.body)
    const { display_filename: displayFilename, ...request } = parsed

    const { result } = await createQuoteUploadIntentWorkflow(req.scope).run({
      input: {
        quote_id: req.params.id,
        actor,
        request,
        display_filename: displayFilename,
      },
    })

    res.status(201).json({
      asset: toQuoteAssetDto(result.asset),
      upload_intent: result.intent,
    })
  } catch (error) {
    sendQuoteError(res, error)
  }
}
