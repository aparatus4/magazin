import {
  StepResponse,
  createStep,
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"

import {
  MediaResultSchema,
  type MediaResult,
  type MediaResultReceipt,
} from "@forma/contracts/commission"

import { isCodedErrorOfType } from "../../lib/commissions/http"
import { resolveCommissions } from "../../lib/commissions/container"
import {
  decideWorkerResult,
  type WorkerResultAsset,
  type WorkerResultRefusalCode,
} from "../../lib/media/result-policy"
import type { CommissionAssetRow } from "../../modules/commissions/service"

/**
 * The worker's result, applied exactly once (§8.7.3 E9, §9.6).
 *
 * This is the sink the pipeline was missing: until now an asset could only
 * become `available` from a throwaway probe. The order is the security story:
 *
 * 1. validate the document against the shared contract (the route already did;
 *    a workflow can be called from a script, so it validates again);
 * 2. read the asset the *result* names, never an id from the query string;
 * 3. decide with the pure policy — ownership of the key, role, digest and
 *    lifecycle all compared against the row Medusa wrote at finalize;
 * 4. write through the module's single transition method, which appends the
 *    audit event in the same transaction.
 *
 * A replay is a 200 with `replayed: true` and no write: the worker retries a
 * delivery it could not confirm, and the second delivery must not be an error
 * the worker reports as a failure.
 */

export type RecordWorkerResultInput = { result: MediaResult }

const NOT_FOUND_REFUSALS = new Set<WorkerResultRefusalCode>([
  "ASSET_NOT_FOUND",
  "ASSET_GONE",
])

function refusalToError(code: WorkerResultRefusalCode): MedusaError {
  return NOT_FOUND_REFUSALS.has(code)
    ? new MedusaError(MedusaError.Types.NOT_FOUND, code)
    : new MedusaError(MedusaError.Types.CONFLICT, code)
}

function receipt(input: {
  assetId: string
  state: string
  outcome: "normalized" | "rejected"
  replayed: boolean
}): MediaResultReceipt {
  return {
    asset_id: input.assetId,
    state: input.state as MediaResultReceipt["state"],
    outcome: input.outcome,
    replayed: input.replayed,
  }
}

const recordWorkerResultStep = createStep(
  "record-commission-worker-result",
  async (
    input: RecordWorkerResultInput,
    { container }
  ): Promise<StepResponse<MediaResultReceipt>> => {
    const parsed = MediaResultSchema.safeParse(input.result)
    if (!parsed.success) throw new MedusaError(MedusaError.Types.INVALID_DATA, "INVALID_RESULT")
    const result = parsed.data

    // A rejection can arrive without an id when the job itself was unreadable;
    // there is nothing to settle in that case, and pretending otherwise would
    // let a malformed job point at any asset.
    if (result.asset_id === null) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "INVALID_RESULT")
    }

    const service = resolveCommissions(container)

    let asset: CommissionAssetRow | null = null
    try {
      asset = await service.retrieveAssetOrThrow(result.asset_id)
    } catch (error) {
      // A missing asset and a malformed id answer identically: one uniform 404.
      if (!isCodedErrorOfType(error, "not_found")) throw error
    }

    const decision = decideWorkerResult({
      asset: asset
        ? ({
            id: asset.id,
            commission_id: asset.commission_id,
            role: asset.role,
            state: asset.state,
            quarantine_key: asset.quarantine_key,
            sha256: asset.sha256,
            byte_size: asset.byte_size,
          } satisfies WorkerResultAsset)
        : null,
      result,
    })

    if (decision.kind === "refuse") throw refusalToError(decision.code)

    if (decision.kind === "replay") {
      return new StepResponse(
        receipt({
          assetId: result.asset_id,
          state: decision.state,
          outcome: decision.state === "available" ? "normalized" : "rejected",
          replayed: true,
        })
      )
    }

    const updated = await service.applyWorkerResult({
      asset_id: result.asset_id,
      outcome: decision.outcome === "clean" ? "clean" : "rejected",
      reason_code: decision.reason_code,
      byte_size: decision.byte_size,
      sha256: decision.sha256,
      object_key: decision.object_key,
      // The worker computes a WebP preview but this runtime drops its bytes, so
      // there is no derivative object to point at yet (§9.6 item 2355).
      preview_key: null,
      scanner_version: decision.scanner_version,
    })

    return new StepResponse(
      receipt({
        assetId: updated.id,
        state: updated.state,
        outcome: decision.outcome === "clean" ? "normalized" : "rejected",
        replayed: false,
      })
    )
  }
)

export const recordWorkerResultWorkflow = createWorkflow(
  "record-commission-worker-result",
  (input: RecordWorkerResultInput) => {
    const result = recordWorkerResultStep(input)
    return new WorkflowResponse(result)
  }
)

export default recordWorkerResultWorkflow
