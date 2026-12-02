import {
  StepResponse,
  createStep,
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"

import { resolveCommissions } from "../../lib/commissions/container"
import { hasMatchingCustomerLink } from "../../lib/commissions/customer-link"
import { resolveMediaStorage } from "../../lib/media"
import type {
  CommissionActor,
  CommissionAssetRow,
  CommissionRow,
} from "../../modules/commissions/service"

/**
 * The customer's "delete on request" path (§9.6 item 2357, D-35).
 *
 * The owner's policy is that a deletion request deletes, so this deliberately
 * ignores the 30-day retention clock and the promotional-use exception: the
 * request itself is the permission to remove the bytes, and an explicit request
 * outranks both.
 *
 * Ordering is the same one the retention sweep uses and for the same reason:
 * objects first, tombstone second. A row flipped to `deleted` while its bytes
 * still sit in a bucket can never be selected again, so a failed removal must
 * leave the row intact and let the customer's next press retry it. Removal is
 * idempotent — a missing object is a success — so a second press of the same
 * button changes nothing and still answers `200`.
 *
 * Every refusal is the same coded `ASSET_NOT_FOUND`: a missing commission, a
 * foreign one, a dangling Module Link, an asset that belongs to another
 * commission and a malformed id are indistinguishable, so neither the id nor
 * the state of a commission can be probed through this route (§8.7.3 C, G2).
 */

export type DeleteCommissionAssetWorkflowInput = {
  commission_id: string
  /** The row id the customer's own DTO carries; never an object key. */
  asset_id: string
  /** Derived from `req.auth_context`; never accepted from the body. */
  actor: CommissionActor
}

export type DeleteCommissionAssetWorkflowOutput = {
  asset: CommissionAssetRow
  commission: CommissionRow
  objects_removed: number
  /** True when the row was already tombstoned and only authorization ran. */
  already_deleted: boolean
}

const ASSET_ID_PATTERN = /^[A-Za-z0-9_]{1,128}$/

/** One answer for every "you may not have this" case. */
function assetNotFound(): MedusaError {
  return new MedusaError(MedusaError.Types.NOT_FOUND, "ASSET_NOT_FOUND")
}

const deleteAssetStep = createStep(
  "delete-commission-asset-on-request",
  async (
    input: DeleteCommissionAssetWorkflowInput,
    { container }
  ): Promise<StepResponse<DeleteCommissionAssetWorkflowOutput>> => {
    // The route authenticates a customer; anyone else is a programming error
    // reaching a customer-owned workflow, and it is refused before any read.
    if (input.actor.kind !== "customer" || !input.actor.id) {
      throw new MedusaError(MedusaError.Types.FORBIDDEN, "FORBIDDEN_ACTOR")
    }
    if (typeof input.asset_id !== "string" || !ASSET_ID_PATTERN.test(input.asset_id)) {
      throw assetNotFound()
    }

    const service = resolveCommissions(container)

    let commission: CommissionRow
    try {
      commission = await service.retrieveCommissionOrThrow(input.commission_id)
    } catch {
      throw assetNotFound()
    }

    // Ownership and the link, before the asset is even read: a foreign caller
    // must not learn whether the asset exists or what state it is in.
    if (commission.owner_customer_id !== input.actor.id) throw assetNotFound()
    if (!(await hasMatchingCustomerLink(container, commission))) throw assetNotFound()

    let asset: CommissionAssetRow
    try {
      asset = await service.retrieveAssetOrThrow(input.asset_id)
    } catch (error) {
      throw assetNotFound()
    }
    if (asset.commission_id !== commission.id) throw assetNotFound()

    // Already gone: the operation is idempotent, and the audit event was written
    // the first time. Answer with the same shape instead of a second event.
    if (asset.state === "deleted") {
      return new StepResponse({
        asset,
        commission,
        objects_removed: 0,
        already_deleted: true,
      })
    }

    const storage = resolveMediaStorage(container)

    const targets: { bucket: "staging" | "quarantine"; key: string }[] = []
    if (asset.staging_key) {
      targets.push({ bucket: "staging", key: asset.staging_key })
    }
    for (const key of new Set(
      [asset.quarantine_key, asset.object_key, asset.preview_key, asset.public_derivative_key].filter(
        (value): value is string => typeof value === "string" && value.length > 0
      )
    )) {
      targets.push({ bucket: "quarantine", key })
    }

    let removed = 0
    for (const target of targets) {
      // A failure here propagates: publishing the tombstone over live bytes
      // would strand them forever, because nothing selects a `deleted` row.
      //
      // `purge`, not `remove`: on a versioned bucket a plain delete writes a
      // delete marker and every earlier version of the photograph stays
      // readable (§8.7.3 K). An explicit request has to mean erasure.
      await storage.purge(target.bucket, target.key)
      removed += 1
    }

    const retired = await service.retireAssetForCustomerRequest({
      asset_id: asset.id,
      actor: input.actor,
    })

    return new StepResponse({
      asset: retired,
      commission,
      objects_removed: removed,
      already_deleted: false,
    })
  }
)

export const deleteCommissionAssetWorkflow = createWorkflow(
  "delete-commission-asset",
  (input: DeleteCommissionAssetWorkflowInput) => {
    const result = deleteAssetStep(input)
    return new WorkflowResponse(result)
  }
)

export default deleteCommissionAssetWorkflow
