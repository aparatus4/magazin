import { createHash } from "node:crypto"

import {
  StepResponse,
  createStep,
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"

import { QUOTE_INTAKE_MAX_BYTES } from "@forma/contracts/quote"

import { resolveQuotes } from "../../lib/quotes/container"
import { digestsMatch } from "../../lib/quotes/snapshot"
import { looksLikeMeshExtension } from "../../lib/quotes/magic"
import { verifyIntentToken } from "../../lib/media/intent-token"
import {
  resolveIntentSecret,
  resolveMediaStorage,
} from "../../lib/media"
import type {
  QuoteActor,
  QuoteAssetRow,
  QuoteRow,
} from "../../modules/quotes/service"
import { enqueueAnalysisWorkflow } from "./enqueue-analysis"

export type FinalizeQuoteUploadWorkflowInput = {
  quote_id: string
  asset_id: string
  actor: QuoteActor
  claim: {
    claimed_byte_size: number
    client_sha256_claim?: string
  }
}

export type FinalizeQuoteUploadWorkflowOutput = {
  asset: QuoteAssetRow
  quote: QuoteRow
  /** True when the claim had already been finalized: a replay, not an error. */
  already_finalized: boolean
  job_id: string | null
  /** False when the file is safe but the queue could not accept it yet. */
  queued: boolean
}

function conflict(code: string): never {
  throw new MedusaError(MedusaError.Types.CONFLICT, code)
}

const ALREADY_FINALIZED_STATES: QuoteAssetRow["state"][] = [
  "quarantined",
  "processing",
  "retryable_error",
  "accepted",
  "rejected",
]

/**
 * Turn a completed browser PUT into a quarantined object (§9.7 items 2564/2587).
 *
 * The order is the security story:
 *
 * 1. claim the intent (`intent → uploaded`) so a replay or a late call dies
 *    here instead of producing a second copy;
 * 2. prove the object came through *this* intent — the token we minted is in
 *    the object's metadata;
 * 3. measure the bytes: size cap, canonical content type, magic bytes and
 *    SHA-256 all come from storage, never from the request body;
 * 4. copy to quarantine, delete staging only after the copy, then enqueue.
 *
 * There is no compensation. A failure after the copy leaves the asset in
 * `uploaded`/`quarantined`, which the expiry sweep resolves; deleting the row
 * would lose the record of what happened.
 */
const finalizeStep = createStep(
  "finalize-quote-upload",
  async (
    input: FinalizeQuoteUploadWorkflowInput,
    { container },
  ): Promise<StepResponse<FinalizeQuoteUploadWorkflowOutput>> => {
    const claim = input.claim
    if (
      !Number.isInteger(claim.claimed_byte_size) ||
      claim.claimed_byte_size <= 0 ||
      claim.claimed_byte_size > QUOTE_INTAKE_MAX_BYTES
    ) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "INVALID_CLAIM")
    }

    const service = resolveQuotes(container)
    const asset = await service.retrieveAssetOrThrow(input.asset_id)
    if (asset.quote_id !== input.quote_id) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, "ASSET_NOT_FOUND")
    }

    const quote = await service.retrieveQuoteOrThrow(input.quote_id)
    if (input.actor.kind === "customer" && input.actor.id !== quote.owner_customer_id) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, "ASSET_NOT_FOUND")
    }

    if (ALREADY_FINALIZED_STATES.includes(asset.state)) {
      // A replay must still agree with the bytes the server measured, or the
      // caller gets 200 for a claim the stored object contradicts (§8.7.3 B).
      if (
        claim.client_sha256_claim &&
        asset.sha256 &&
        !digestsMatch(claim.client_sha256_claim, asset.sha256)
      ) {
        conflict("CHECKSUM_MISMATCH")
      }
      return new StepResponse({
        asset,
        quote,
        already_finalized: true,
        job_id: asset.analysis_job_id,
        queued: asset.state === "processing",
      })
    }
    if (asset.state === "expired" || asset.state === "deleted") {
      conflict("ASSET_EXPIRED")
    }
    if (asset.state === "abandoned") conflict("ASSET_ABANDONED")
    if (!asset.staging_key || !asset.quarantine_key) conflict("ASSET_INTENT_INCOMPLETE")

    // 1. Claim. `uploaded` means a previous attempt claimed and failed later;
    //    the copy is idempotent, so continue from there.
    let current = asset
    if (asset.state === "intent") {
      current = await service.claimAssetFinalize({
        asset_id: asset.id,
        quote_id: asset.quote_id,
        claimed_byte_size: claim.claimed_byte_size,
      })
    } else if (asset.state !== "uploaded") {
      conflict("ASSET_NOT_FINALIZABLE")
    }

    const storage = resolveMediaStorage(container)

    // 2. The object exists in staging and carries the intent we minted.
    const head = await storage.head("staging", current.staging_key!)
    if (!head) conflict("OBJECT_MISSING")

    const intentExpiresAt = current.intent_expires_at ?? new Date(0)
    const tokenOk = verifyIntentToken(head.metadata.intent, {
      secret: resolveIntentSecret(container),
      assetId: current.id,
      objectKey: current.staging_key!,
      expiresAt: intentExpiresAt,
    })
    if (!tokenOk) conflict("INTENT_TOKEN_MISMATCH")
    if (intentExpiresAt.getTime() < Date.now()) conflict("INTENT_EXPIRED")

    // 3. Measured truth. A signed URL cannot cap the body; this is the cap.
    if (head.byteSize <= 0 || head.byteSize > QUOTE_INTAKE_MAX_BYTES) {
      conflict("BYTE_SIZE_MISMATCH")
    }
    if (head.byteSize !== current.claimed_byte_size) conflict("BYTE_SIZE_MISMATCH")
    if (head.contentType && head.contentType !== current.declared_content_type) {
      conflict("CONTENT_TYPE_MISMATCH")
    }

    const bytes = await storage.read("staging", current.staging_key!, {
      maxBytes: QUOTE_INTAKE_MAX_BYTES,
    })
    if (!looksLikeMeshExtension(bytes, current.extension)) {
      conflict("FILE_TYPE_MISMATCH")
    }

    const sha256 = createHash("sha256").update(bytes).digest("hex")
    if (claim.client_sha256_claim && !digestsMatch(claim.client_sha256_claim, sha256)) {
      conflict("CHECKSUM_MISMATCH")
    }

    // 4. Quarantine copy, then staging removal only after the copy exists.
    await storage.put(
      "quarantine",
      current.quarantine_key!,
      bytes,
      current.declared_content_type,
      {
        intent: head.metadata.intent ?? "",
        "claimed-bytes": String(current.claimed_byte_size),
        sha256,
      },
    )

    try {
      // `purge`, not `remove`: on a versioned bucket a plain delete only writes a
      // delete marker, so the uploaded model stayed readable by version id.
      await storage.purge("staging", current.staging_key!)
    } catch {
      // Best effort: the upload signer key may not carry DeleteObject, and a
      // leftover staging object expires with the intent.
    }

    const quarantined = await service.markAssetQuarantined({
      asset_id: current.id,
      quote_id: current.quote_id,
      byte_size: bytes.byteLength,
      sha256,
      client_sha256_claim: claim.client_sha256_claim ?? null,
    })

    // 5. Enqueue. The file is safe whether or not the queue is reachable; a
    //    failed publish leaves `quarantined`, which the retry path can pick up
    //    without re-uploading or re-measuring anything.
    let jobId: string | null = null
    let queued = false
    let finalAsset = quarantined.asset
    let finalQuote = quarantined.quote
    try {
      const { result } = await enqueueAnalysisWorkflow(container).run({
        input: {
          quote_id: quarantined.asset.quote_id,
          asset_id: quarantined.asset.id,
        },
        throwOnError: false,
      })
      jobId = result?.job_id ?? null
      queued = result?.enqueued ?? false
      // The enqueue moved the asset and the quote into `processing`; returning
      // the pre-enqueue rows would show the caller a state the database has
      // already left behind.
      if (result?.asset && result?.quote) {
        finalAsset = result.asset
        finalQuote = result.quote
      }
    } catch {
      queued = false
    }

    return new StepResponse({
      asset: finalAsset,
      quote: finalQuote,
      already_finalized: false,
      job_id: jobId,
      queued,
    })
  },
)

export const finalizeQuoteUploadWorkflow = createWorkflow(
  "finalize-quote-upload",
  (input: FinalizeQuoteUploadWorkflowInput) => {
    const result = finalizeStep(input)
    return new WorkflowResponse(result)
  },
)

export default finalizeQuoteUploadWorkflow
