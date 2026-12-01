import {
  StepResponse,
  createStep,
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"

import { resolveCommissions } from "../../lib/commissions/container"
import { resolveMediaStorage } from "../../lib/media"
import type { CommissionAssetRow } from "../../modules/commissions/service"

/**
 * Retention deletion is a *policy* decision, not an engineering one: how long a
 * customer's photographs may be kept is still open in PLAN.md §3/§11. Until it
 * is recorded the workflow refuses a retention sweep outright rather than
 * inheriting a number from a config default.
 */
export const RETENTION_POLICY_APPROVED = false

export type DeleteExpiredAssetsWorkflowInput = {
  /** Intents whose expiry is older than this are expired and cleaned up. */
  cutoff: string | Date
  /** Deliberately unused until the retention policy is approved. */
  retention_cutoff?: string | Date | null
  limit?: number
}

export type DeleteExpiredAssetsWorkflowOutput = {
  expired_assets: number
  objects_removed: number
  failures: { asset_id: string; bucket: "staging" | "quarantine"; error: string }[]
}

const asDate = (value: string | Date): Date =>
  value instanceof Date ? value : new Date(value)

/**
 * Expire stale upload intents and delete their private objects.
 *
 * An `intent` or `uploaded` asset past `intent_expires_at` is dead weight that
 * still occupies two private buckets; this is the only path that removes it. It
 * is idempotent: an already-`expired` row is not re-selected, and a missing
 * object is a success, not a failure.
 */
const expireStep = createStep(
  "expire-commission-assets",
  async (
    input: DeleteExpiredAssetsWorkflowInput,
    { container }
  ): Promise<StepResponse<DeleteExpiredAssetsWorkflowOutput>> => {
    if (input.retention_cutoff) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "RETENTION_POLICY_UNDECIDED"
      )
    }

    const cutoff = asDate(input.cutoff)
    if (Number.isNaN(cutoff.getTime())) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "Invalid cutoff")
    }

    const service = resolveCommissions(container)
    const storage = resolveMediaStorage(container)

    const expired: CommissionAssetRow[] = await service.expireAssetsBefore(cutoff)
    const failures: DeleteExpiredAssetsWorkflowOutput["failures"] = []
    let objectsRemoved = 0

    for (const asset of expired) {
      const targets: { bucket: "staging" | "quarantine"; key: string | null }[] = [
        { bucket: "staging", key: asset.staging_key },
        { bucket: "quarantine", key: asset.quarantine_key },
      ]

      for (const target of targets) {
        if (!target.key) continue
        try {
          await storage.remove(target.bucket, target.key)
          objectsRemoved += 1
        } catch (error) {
          // A failed delete is recorded, not thrown: one stubborn object must
          // not stop the rest of the sweep from running.
          failures.push({
            asset_id: asset.id,
            bucket: target.bucket,
            error: (error as Error).name || "DELETE_FAILED",
          })
        }
      }
    }

    return new StepResponse({
      expired_assets: expired.length,
      objects_removed: objectsRemoved,
      failures,
    })
  }
)

export const deleteExpiredAssetsWorkflow = createWorkflow(
  "delete-expired-commission-assets",
  (input: DeleteExpiredAssetsWorkflowInput) => {
    const result = expireStep(input)
    return new WorkflowResponse(result)
  }
)

export default deleteExpiredAssetsWorkflow
