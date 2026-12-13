import {
  StepResponse,
  createStep,
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"

import { resolveQuotes } from "../../lib/quotes/container"
import { resolveMediaStorage } from "../../lib/media"
import {
  isQuoteRetentionApproved,
  quoteRetentionCutoffs,
} from "../../lib/quotes/retention"
import type { QuoteAssetRow } from "../../modules/quotes/service"

export type PurgeRetainedAssetsWorkflowInput = {
  /**
   * Overrides the deployment gate for this run. The job never passes it; the
   * verifier does, because a fixture cannot flip legal approval on.
   */
  approved?: boolean
  now?: string | Date
}

export type PurgeRetainedAssetsWorkflowOutput = {
  approved: boolean
  candidates: number
  objects_removed: number
  failures: { asset_id: string; bucket: "staging" | "quarantine"; error: string }[]
}

/**
 * The retention half of §9.7 item 2578.
 *
 * Durations come from §8.7.3 K through `quoteRetentionCutoffs`, and the sweep
 * is off unless `QUOTE_RETENTION_APPROVED=true` because the table is still a
 * proposal pending legal review (D-2). With the gate off this workflow reads
 * nothing and writes nothing: an agent must not make a customer's file vanish
 * on a guessed deadline.
 *
 * With it on, the order is the one every erasure path here uses: purge every
 * object version first, tombstone the row second. A failed object delete leaves
 * the row in `rejected`/`accepted`, so the next tick selects it again — the
 * sweep deliberately does not move a row to an intermediate state it would then
 * have to remember.
 */
const purgeStep = createStep(
  "purge-retained-quote-assets",
  async (
    input: PurgeRetainedAssetsWorkflowInput,
    { container },
  ): Promise<StepResponse<PurgeRetainedAssetsWorkflowOutput>> => {
    const approved = input.approved ?? isQuoteRetentionApproved()
    if (!approved) {
      return new StepResponse({
        approved: false,
        candidates: 0,
        objects_removed: 0,
        failures: [],
      })
    }

    const now = input.now instanceof Date ? input.now : new Date(input.now ?? Date.now())
    if (Number.isNaN(now.getTime())) throw new Error("INVALID_NOW retention")

    const cutoffs = quoteRetentionCutoffs(now)
    const service = resolveQuotes(container)
    const storage = resolveMediaStorage(container)

    const candidates: QuoteAssetRow[] = await service.listRetainedAssets(cutoffs)

    const failures: PurgeRetainedAssetsWorkflowOutput["failures"] = []
    let objectsRemoved = 0

    for (const asset of candidates) {
      let clean = true
      for (const target of [
        { bucket: "staging" as const, key: asset.staging_key },
        { bucket: "quarantine" as const, key: asset.quarantine_key },
      ]) {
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

      if (clean) await service.tombstoneRetainedAsset(asset.id)
    }

    return new StepResponse({
      approved: true,
      candidates: candidates.length,
      objects_removed: objectsRemoved,
      failures,
    })
  },
)

export const purgeRetainedAssetsWorkflow = createWorkflow(
  "purge-retained-quote-assets",
  (input: PurgeRetainedAssetsWorkflowInput) => {
    const result = purgeStep(input)
    return new WorkflowResponse(result)
  },
)

export default purgeRetainedAssetsWorkflow
