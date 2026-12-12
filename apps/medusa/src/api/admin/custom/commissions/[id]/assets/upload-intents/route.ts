import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { sendCommissionError } from "../../../../../../../lib/commissions/http"
import {
  requireStaffActor,
  type StaffRequest,
} from "../../../../../../../lib/staff-access/require-role"
import { createUploadIntentWorkflow } from "../../../../../../../workflows/commissions/create-upload-intent"
import { AdminProofUploadIntentBodySchema, parseBody } from "../../../validators"

/**
 * POST /admin/custom/commissions/:id/assets/upload-intents — an artist uploads
 * the proof sheet (§9.6 item 2355, §12 B-1).
 *
 * Until this route existed the board could only send a proof that *already*
 * existed: the only upload-intent route was the customer one, and
 * `assertActorMayRequestRole` refuses a customer `role: "proof"` with
 * `FORBIDDEN_ROLE`. A proof asset could therefore only be created by an
 * in-process verifier script, which is not a studio workflow.
 *
 * The role is not in the body. Staff may write `proof` and nothing else here, so
 * the server names it — a request that tries to pass `role`, `owner_customer_id`
 * or an object key is a 400 naming the key (the schema is `.strict()`). The
 * content type is the shared raster-only enum and the size the source-photo
 * ceiling, because a proof is decoded by the same worker that decodes a photo
 * (§8.7.2 F-17).
 *
 * Consent blocks stay off this route on purpose: likeness and marketing consent
 * are the customer's to give, never the studio's to record about them.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor } = requireStaffActor(req as StaffRequest)
    const body = parseBody(AdminProofUploadIntentBodySchema, req.body)

    const { result } = await createUploadIntentWorkflow(req.scope).run({
      input: {
        commission_id: req.params.id,
        actor,
        request: { role: "proof", ...body },
      },
    })

    res.status(201).json({ asset: result.asset, upload_intent: result.intent })
  } catch (error) {
    sendCommissionError(res, error)
  }
}
