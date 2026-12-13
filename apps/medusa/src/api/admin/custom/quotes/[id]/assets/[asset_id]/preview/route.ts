import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"

import { sendQuoteError } from "../../../../../../../../lib/quotes/http"
import { resolveQuotes } from "../../../../../../../../lib/quotes/container"
import {
  PREVIEW_URL_TTL_SECONDS,
  resolveMediaDownloadSigner,
} from "../../../../../../../../lib/media/download-signer"
import {
  requireStaffActor,
  type StaffRequest,
} from "../../../../../../../../lib/staff-access/require-role"

/**
 * GET /admin/custom/quotes/:id/assets/:asset_id/preview
 *
 * A short-lived signed GET for one private model, minted only after staff
 * authorization (§8.7.3 C, T-02). The browser never receives an object key: the
 * route reads it server-side and answers a URL that expires in five minutes.
 *
 * Deliberate order of refusals:
 *
 * 1. authority — `authenticate("user")` + `requireRole(read)`, re-checked in the
 *    handler so a matcher gap fails closed;
 * 2. existence — a missing asset and an asset of another quote answer the same
 *    coded 404;
 * 3. state — only `accepted` bytes are previewable. Quarantined or rejected
 *    bytes have not passed the scan, and signing them would let a staff tab
 *    render a file the pipeline refused;
 * 4. configuration — with no download-signer key provisioned the route answers
 *    a coded 503 instead of falling back to the upload credentials.
 *
 * The response is `no-store`/`no-referrer`, and the URL is never logged.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    requireStaffActor(req as StaffRequest)

    const service = resolveQuotes(req.scope)
    const quote = await service.retrieveQuoteOrThrow(req.params.id)
    const asset = await service.retrieveAssetOrThrow(req.params.asset_id)

    if (asset.quote_id !== quote.id) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, "ASSET_NOT_FOUND")
    }
    if (asset.state !== "accepted") {
      throw new MedusaError(MedusaError.Types.CONFLICT, "ASSET_NOT_AVAILABLE")
    }

    const key = asset.quarantine_key
    if (!key) {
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
        content_type: asset.declared_content_type,
        display_filename: asset.original_filename,
        spec_revision: asset.spec_revision,
      })
  } catch (error) {
    sendQuoteError(res, error)
  }
}
