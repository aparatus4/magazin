import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"

import { resolveCommissions } from "../../../../../../lib/commissions/container"
import { sendCommissionError } from "../../../../../../lib/commissions/http"
import {
  PREVIEW_URL_TTL_SECONDS,
  resolveMediaDownloadSigner,
} from "../../../../../../lib/media/download-signer"

/**
 * GET /store/custom/gallery/:public_asset_id/thumbnail
 *
 * The signed-redirect caller D-36 reserved for thumbnails (§9.6 item 2355,
 * D-39 decision 12). Public: no customer session, because a gallery tile is
 * public. The URL names an opaque `public_asset_id`, never a key, bucket or
 * commission.
 *
 * Every "you cannot have this" case answers one coded 404 `ASSET_NOT_FOUND`:
 * unknown, consented-but-unpublished, withdrawn and tombstoned are
 * indistinguishable, so the route is not an oracle for what exists.
 *
 * With no private storage provisioned it answers 503 `MEDIA_NOT_CONFIGURED`
 * without naming a variable (D-33).
 */

const PUBLIC_ASSET_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

/** One answer for every "you may not have this" case. */
function assetNotFound(): MedusaError {
  return new MedusaError(MedusaError.Types.NOT_FOUND, "ASSET_NOT_FOUND")
}

export async function GET(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const publicAssetId = req.params.public_asset_id
    if (typeof publicAssetId !== "string" || !PUBLIC_ASSET_ID_PATTERN.test(publicAssetId)) {
      throw assetNotFound()
    }

    const service = resolveCommissions(req.scope)
    let asset
    try {
      asset = await service.retrievePublishedMarketingAssetByPublicId(publicAssetId)
    } catch (error) {
      // Collapse the service's coded not-found so the body is byte-identical
      // to the malformed-id refusal above.
      if (error instanceof MedusaError && error.type === MedusaError.Types.NOT_FOUND) {
        throw assetNotFound()
      }
      throw error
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

    const key = asset.public_derivative_key
    if (!key) throw assetNotFound()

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
        // The served bytes are the worker's WebP derivative, not the source
        // upload (the row's `content_type` describes the original file).
        content_type: "image/webp",
      })
  } catch (error) {
    sendCommissionError(res, error)
  }
}
