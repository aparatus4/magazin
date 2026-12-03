import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"

import { sendCommissionError } from "../../../../../../../../lib/commissions/http"
import { resolveCommissions } from "../../../../../../../../lib/commissions/container"
import {
  PREVIEW_URL_TTL_SECONDS,
  resolveMediaDownloadSigner,
} from "../../../../../../../../lib/media/download-signer"
import {
  requireStaffActor,
  type StaffRequest,
} from "../../../../../../../../lib/staff-access/require-role"

/**
 * GET /admin/custom/commissions/:id/assets/:asset_id/preview
 *
 * A short-lived signed GET for one private object, minted only after staff
 * authorization (§8.7.3 C, T-02). The browser never receives an object key: the
 * route reads it server-side from the asset row and answers with a URL that
 * expires in five minutes.
 *
 * Deliberate order of refusals:
 *
 * 1. authority — `authenticate("user")` + `requireRole(read)` in middlewares,
 *    re-checked in the handler by `requireStaffActor`, so a matcher gap fails
 *    closed;
 * 2. existence — a missing asset and an asset belonging to another commission
 *    answer the *same* coded 404, not 404-vs-409;
 * 3. state — only `available` bytes are previewable. A quarantined or rejected
 *    object has not passed the scan, and signing it would let a staff tab render
 *    a file the pipeline refused;
 * 4. configuration — with no download-signer key provisioned the route answers
 *    a coded 503 instead of falling back to the upload credentials.
 *
 * The response is `no-store`/`no-referrer`, and the URL is never logged: a log
 * line with a signature in it is a credential in a log file.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    requireStaffActor(req as StaffRequest)

    const service = resolveCommissions(req.scope)
    const commission = await service.retrieveCommissionOrThrow(req.params.id)
    const asset = await service.retrieveAssetOrThrow(req.params.asset_id)

    // Same answer for "no such asset" and "somebody else's asset": a staff
    // member may read any commission, but the asset must still belong to the
    // commission in the path, and the two failures are indistinguishable.
    if (asset.commission_id !== commission.id) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, "ASSET_NOT_FOUND")
    }

    if (asset.state !== "available") {
      throw new MedusaError(MedusaError.Types.CONFLICT, "ASSET_NOT_AVAILABLE")
    }

    const key = asset.quarantine_key ?? asset.public_derivative_key
    if (!key) {
      // An `available` row without a key is a pipeline inconsistency, not a
      // missing file: refuse rather than sign an empty string.
      throw new MedusaError(MedusaError.Types.CONFLICT, "ASSET_OBJECT_MISSING")
    }

    const signer = resolveMediaDownloadSigner(req.scope)
    if (!signer) {
      res
        .status(503)
        .setHeader("Cache-Control", "no-store")
        .json({
          type: "service_unavailable",
          code: "MEDIA_NOT_CONFIGURED",
          message: "Private media storage is not configured in this environment",
        })
      return
    }

    const signed = await signer.signGet({
      key,
      expiresInSeconds: PREVIEW_URL_TTL_SECONDS,
    })

    res
      .status(200)
      .setHeader("Cache-Control", "no-store")
      .setHeader("Pragma", "no-cache")
      .setHeader("Referrer-Policy", "no-referrer")
      .setHeader("X-Content-Type-Options", "nosniff")
      .json({
        url: signed.url,
        expires_at: signed.expiresAt.toISOString(),
        content_type: asset.content_type,
        display_filename: asset.display_filename,
        proof_revision: asset.proof_revision,
      })
  } catch (error) {
    sendCommissionError(res, error)
  }
}
