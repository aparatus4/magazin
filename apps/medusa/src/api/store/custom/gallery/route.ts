import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { resolveCommissions } from "../../../../lib/commissions/container"
import { sendCommissionError } from "../../../../lib/commissions/http"
import {
  PUBLIC_GALLERY_LIMIT,
  isPubliclyPublished,
  toPublicGalleryItem,
} from "../../../../lib/commissions/marketing"
import type { CommissionAssetRow } from "../../../../modules/commissions/service"

/**
 * GET /store/custom/gallery
 *
 * The public gallery (§9.6 item 2355, D-39 decision 11). Anonymous by design:
 * a publishable key scopes the request to the store, but there is **no customer
 * authentication**, because the whole point is that a visitor can look.
 *
 * It is bounded and anonymous — at most 60 published items, and each carries
 * only `public_asset_id`, `display_name`, `published_at`, `role` and
 * `content_type`. No owner id, commission id, object key, filename or consent
 * version, so a gallery response cannot be turned into an inventory of the
 * studio's customers.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const service = resolveCommissions(req.scope)
    const assets = await service.listPublishedMarketingAssets(PUBLIC_GALLERY_LIMIT)

    // Narrow once, so the projection cannot be handed a half-published row.
    const published = assets.filter(
      (
        asset
      ): asset is CommissionAssetRow & {
        public_derivative_key: string
        marketing_published_at: Date
      } =>
        isPubliclyPublished(asset) &&
        asset.public_derivative_key !== null &&
        asset.marketing_published_at !== null
    )

    res
      .status(200)
      .setHeader("Cache-Control", "no-store")
      .setHeader("Referrer-Policy", "no-referrer")
      .setHeader("X-Content-Type-Options", "nosniff")
      .json({
        items: published.map(toPublicGalleryItem),
        count: published.length,
        limit: PUBLIC_GALLERY_LIMIT,
      })
  } catch (error) {
    sendCommissionError(res, error)
  }
}
