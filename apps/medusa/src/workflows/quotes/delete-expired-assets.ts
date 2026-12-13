import {
  StepResponse,
  createStep,
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"

import { resolveQuotes } from "../../lib/quotes/container"
import { resolveMediaStorage } from "../../lib/media"
import type { QuoteAssetRow } from "../../modules/quotes/service"

export type DeleteExpiredAssetsWorkflowInput = {
  /** Intents whose own expiry is older than this are expired and purged. */
  cutoff: string | Date
}

export type DeleteExpiredAssetsWorkflowOutput = {
  expired_assets: number
  objects_removed: number
  failures: { asset_id: string; bucket: "staging" | "quarantine"; error: string }[]
}

/**
 * Remove the private bytes of abandoned uploads (§9.7 items 2578/2583).
 *
 * An `intent`/`uploaded` asset past its own expiry holds one or two private
 * objects nothing else will ever remove. The order is delete-then-tombstone:
 * a row flipped to `deleted` while its bytes remain is never selected again,
 * so a failed delete would become permanent — this way a failure leaves the
 * row in place for the next tick.
 *
 * Accepted models are deliberately untouched: the retention period for a
 * customer's source file is a policy the plan has not fixed, and an accepted
 * quote is a record the studio may need to produce.
 */
const expireAssetsStep = createStep(
  "delete-expired-quote-assets",
  async (
    input: DeleteExpiredAssetsWorkflowInput,
    { container },
  ): Promise<StepResponse<DeleteExpiredAssetsWorkflowOutput>> => {
    const cutoff = input.cutoff instanceof Date ? input.cutoff : new Date(input.cutoff)
    if (Number.isNaN(cutoff.getTime())) {
      throw new Error("INVALID_CUTOFF cutoff")
    }

    const service = resolveQuotes(container)
    const storage = resolveMediaStorage(container)
    const expired: QuoteAssetRow[] = await service.expireAssetsBefore(cutoff)

    const failures: DeleteExpiredAssetsWorkflowOutput["failures"] = []
    let objectsRemoved = 0

    for (const asset of expired) {
      const targets: { bucket: "staging" | "quarantine"; key: string | null }[] = [
        { bucket: "staging", key: asset.staging_key },
        { bucket: "quarantine", key: asset.quarantine_key },
      ]

      let clean = true
      for (const target of targets) {
        if (!target.key) continue
        try {
          await storage.purge(target.bucket, target.key)
          objectsRemoved += 1
        } catch (error) {
          clean = false
          failures.push({
            asset_id: asset.id,
            bucket: target.bucket,
            error: (error as Error).name || "DELETE_FAILED",
          })
        }
      }

      // Only a fully purged asset is tombstoned; a partial failure keeps the
      // row so the next tick retries the same keys.
      if (clean) await service.tombstoneAsset(asset.id)
    }

    return new StepResponse({
      expired_assets: expired.length,
      objects_removed: objectsRemoved,
      failures,
    })
  },
)

export const deleteExpiredAssetsWorkflow = createWorkflow(
  "delete-expired-quote-assets",
  (input: DeleteExpiredAssetsWorkflowInput) => {
    const result = expireAssetsStep(input)
    return new WorkflowResponse(result)
  },
)

export default deleteExpiredAssetsWorkflow
