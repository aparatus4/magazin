import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"

import { MAX_SOURCE_BYTE_SIZE } from "@forma/contracts/commission"

import { resolveCommissions } from "../../../../../../../lib/commissions/container"
import { hasMatchingCustomerLink } from "../../../../../../../lib/commissions/customer-link"
import {
  sendCommissionError,
  requireCustomerActor,
  type CommissionStoreRequest,
} from "../../../../../../../lib/commissions/http"
import { resolveDeliverableAsset } from "../../../../../../../lib/media/asset-delivery"
import { resolveMediaObjectReader } from "../../../../../../../lib/media/download-signer"

/**
 * GET /store/custom/commissions/assets/:public_asset_id/content
 *
 * The byte half of D-1 (hybrid: proxy proofs and models, sign only thumbnails).
 * The storefront's `/api/private/commissions/:asset_id` resolver calls this with
 * the customer's bearer token and re-emits the bytes; no signed URL is ever
 * handed to a browser for a proof or a model.
 *
 * Every refusal except "no private storage in this environment" is the same
 * coded 404: missing asset, somebody else's asset, a dangling Module Link, an
 * asset still in quarantine and one retired by the retention sweep are
 * indistinguishable, so a `public_asset_id` cannot be probed and the state of a
 * commission cannot be inferred from it (§8.7.3 C, G2).
 *
 * The bytes are bounded by the size finalize measured, and the response carries
 * the five headers a private proxy needs: `no-store`, `no-referrer`, `nosniff`,
 * a fixed MIME type and a server-composed filename.
 */

const PUBLIC_ASSET_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

/** One answer for every "you may not have this" case. */
function assetNotFound(): MedusaError {
  return new MedusaError(MedusaError.Types.NOT_FOUND, "ASSET_NOT_FOUND")
}

export async function GET(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { customerId } = requireCustomerActor(req as CommissionStoreRequest)

    const publicAssetId = req.params.public_asset_id
    if (typeof publicAssetId !== "string" || !PUBLIC_ASSET_ID_PATTERN.test(publicAssetId)) {
      throw assetNotFound()
    }

    const service = resolveCommissions(req.scope)

    let asset
    try {
      asset = await service.retrieveAssetByPublicId(publicAssetId)
    } catch (error) {
      // The service raises its own coded not-found; collapse it here so the
      // response body is byte-identical to the foreign-asset refusal.
      if (error instanceof MedusaError && error.type === MedusaError.Types.NOT_FOUND) {
        throw assetNotFound()
      }
      throw error
    }

    let commission
    try {
      commission = await service.retrieveCommissionOrThrow(asset.commission_id)
    } catch (error) {
      if (error instanceof MedusaError && error.type === MedusaError.Types.NOT_FOUND) {
        throw assetNotFound()
      }
      throw error
    }

    const linkMatched = await hasMatchingCustomerLink(req.scope, commission)

    const delivery = resolveDeliverableAsset({
      asset,
      commission,
      customerId,
      linkMatched,
    })
    if (!delivery.ok) throw assetNotFound()

    const reader = resolveMediaObjectReader(req.scope)
    if (!reader) {
      res.status(503).json({
        type: "service_unavailable",
        code: "MEDIA_NOT_CONFIGURED",
        message: "MEDIA_NOT_CONFIGURED",
      })
      return
    }

    let bytes
    try {
      bytes = await reader.read({
        key: delivery.key,
        // A row without a measured size predates finalize's byte count; the
        // contract's source cap is the widest object this pipeline accepts.
        maxBytes: delivery.byte_size ?? MAX_SOURCE_BYTE_SIZE,
      })
    } catch (error) {
      // Codes only: the storage error can name a bucket and a key.
      console.warn(
        `[media] asset delivery read failed (${
          error instanceof Error ? error.name : "unknown"
        })`
      )
      throw assetNotFound()
    }

    res
      .status(200)
      .setHeader("Content-Type", delivery.content_type)
      .setHeader("Content-Length", String(bytes.body.byteLength))
      .setHeader("Content-Disposition", `inline; filename="${delivery.filename}"`)
      .setHeader("Cache-Control", "private, no-store, max-age=0")
      .setHeader("Pragma", "no-cache")
      .setHeader("Referrer-Policy", "no-referrer")
      .setHeader("X-Content-Type-Options", "nosniff")
      .setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self'")
      .setHeader("Cross-Origin-Resource-Policy", "same-origin")
      .send(Buffer.from(bytes.body))
  } catch (error) {
    sendCommissionError(res, error)
  }
}
