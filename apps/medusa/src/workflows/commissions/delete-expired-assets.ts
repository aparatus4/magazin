import {
  StepResponse,
  createStep,
  createWorkflow,
  transform,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"

import { resolveCommissions } from "../../lib/commissions/container"
import { resolveMediaStorage } from "../../lib/media"
import type { CommissionAssetRow, CommissionRow } from "../../modules/commissions/service"

/**
 * Two sweeps, one workflow (§9.6 "Make consent/deletion operational", D-35).
 *
 * 1. **Stale upload intents.** An `intent`/`uploaded` asset past its own expiry
 *    is dead weight holding two private objects. Nothing else removes it.
 * 2. **Retention.** A terminal commission whose 30-day clock has run out loses
 *    its private objects and gets tombstoned rows plus an audit event. An asset
 *    the customer allowed promotional use on is skipped, however old it is —
 *    the permission is what keeps the photograph, and it is re-read from the
 *    asset on every tick so a later grant protects it and a withdrawal does not.
 *
 * Both are idempotent: a tombstoned row is not re-selected, a missing object is
 * a success, and the retention deadline is a timestamp rather than a flag, so
 * repeating a tick changes nothing. Nothing here touches the accounting trail —
 * charges, orders and events stay; only the photographs go.
 */

export type DeleteExpiredAssetsWorkflowInput = {
  /** Intents whose expiry is older than this are expired and cleaned up. */
  cutoff: string | Date
  /** Retention cutoff; defaults to `cutoff`. */
  retention_cutoff?: string | Date | null
  limit?: number
}

export type DeleteExpiredAssetsWorkflowOutput = {
  expired_assets: number
  retention_assets: number
  objects_removed: number
  kept_by_promotion_consent: number
  failures: { asset_id: string; bucket: "staging" | "quarantine"; error: string }[]
}

const asDate = (value: string | Date): Date =>
  value instanceof Date ? value : new Date(value)

function readCutoff(value: string | Date, field: string): Date {
  const date = asDate(value)
  if (Number.isNaN(date.getTime())) {
    throw new Error(`INVALID_CUTOFF ${field}`)
  }
  return date
}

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
    const cutoff = readCutoff(input.cutoff, "cutoff")

    const service = resolveCommissions(container)
    const storage = resolveMediaStorage(container)

    const expired: CommissionAssetRow[] = await service.expireAssetsBefore(cutoff)
    const failures: DeleteExpiredAssetsWorkflowOutput["failures"] = []
    let objectsRemoved = 0

    for (const asset of expired) {
      const targets: { bucket: "staging" | "quarantine"; key: string | null }[] = [
        { bucket: "staging", key: asset.staging_key },
        { bucket: "quarantine", key: asset.quarantine_key },
        // The worker's preview is private bytes too, and an abandoned intent
        // never reached a publish.
        { bucket: "quarantine", key: asset.preview_key },
      ]

      for (const target of targets) {
        if (!target.key) continue
        try {
          await storage.purge(target.bucket, target.key)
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
      retention_assets: 0,
      objects_removed: objectsRemoved,
      kept_by_promotion_consent: 0,
      failures,
    })
  }
)

/** Asset states the retention sweep may retire: everything that can hold bytes. */
const RETIRABLE_STATES = [
  "uploaded",
  "quarantined",
  "processing",
  "available",
  "rejected",
  "expired",
]

/**
 * Delete a terminal commission's photographs once the approved window has run
 * out (§11 D-35).
 *
 * Order matters and is deliberate: the objects go **first**, the tombstone
 * second. A row flipped to `deleted` while its bytes still sit in a bucket would
 * never be selected again — the sweep reads state — so the only recoverable
 * ordering is remove-then-tombstone. A removal failure leaves the row intact
 * and the next tick retries it; `remove` itself is idempotent.
 */
const retentionStep = createStep(
  "delete-retention-commission-assets",
  async (
    input: DeleteExpiredAssetsWorkflowInput,
    { container }
  ): Promise<StepResponse<DeleteExpiredAssetsWorkflowOutput>> => {
    const cutoff = readCutoff(input.retention_cutoff ?? input.cutoff, "retention_cutoff")

    const service = resolveCommissions(container)
    const storage = resolveMediaStorage(container)

    const failures: DeleteExpiredAssetsWorkflowOutput["failures"] = []
    let retired = 0
    let objectsRemoved = 0
    let keptByConsent = 0

    const commissions: CommissionRow[] = await service.listCommissionsDueForRetention(
      cutoff,
      input.limit ?? 200
    )

    for (const commission of commissions) {
      const assets: CommissionAssetRow[] = await service.listAssets(commission.id)

      for (const asset of assets) {
        if (asset.state === "deleted") continue
        if (!RETIRABLE_STATES.includes(asset.state)) continue

        // The permission, not the commission deadline, is what keeps a
        // photograph: a grant made after delivery must still protect it.
        if (asset.marketing_consent_at) {
          keptByConsent += 1
          continue
        }

        const targets: { bucket: "staging" | "quarantine"; key: string }[] = []
        if (asset.staging_key) targets.push({ bucket: "staging", key: asset.staging_key })
        for (const key of new Set(
          [asset.quarantine_key, asset.object_key, asset.preview_key, asset.public_derivative_key].filter(
            (value): value is string => typeof value === "string" && value.length > 0
          )
        )) {
          targets.push({ bucket: "quarantine", key })
        }

        let failed = false
        for (const target of targets) {
          try {
            // Erasure, so every version goes: a versioned bucket would otherwise
            // keep the photograph readable behind a delete marker.
            await storage.purge(target.bucket, target.key)
            objectsRemoved += 1
          } catch (error) {
            failed = true
            failures.push({
              asset_id: asset.id,
              bucket: target.bucket,
              error: (error as Error).name || "DELETE_FAILED",
            })
          }
        }

        // Never tombstone over a failed removal: the row is the retry ticket.
        if (failed) continue

        await service.retireAssetForRetention({ asset_id: asset.id })
        retired += 1
      }
    }

    return new StepResponse({
      expired_assets: 0,
      retention_assets: retired,
      objects_removed: objectsRemoved,
      kept_by_promotion_consent: keptByConsent,
      failures,
    })
  }
)

export const deleteExpiredAssetsWorkflow = createWorkflow(
  "delete-expired-commission-assets",
  (input: DeleteExpiredAssetsWorkflowInput) => {
    const expired = expireStep(input)
    const retention = retentionStep(input)

    // One flat result: callers (and the verifier) read counts, not step names.
    const result = transform(
      { expired, retention },
      (data): DeleteExpiredAssetsWorkflowOutput => ({
        expired_assets: data.expired.expired_assets,
        retention_assets: data.retention.retention_assets,
        objects_removed: data.expired.objects_removed + data.retention.objects_removed,
        kept_by_promotion_consent: data.retention.kept_by_promotion_consent,
        failures: [...data.expired.failures, ...data.retention.failures],
      })
    )

    return new WorkflowResponse(result)
  }
)

export default deleteExpiredAssetsWorkflow
