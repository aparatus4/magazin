import { createHash, randomUUID } from "node:crypto"

import {
  StepResponse,
  createStep,
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"

import {
  CommissionAssetDtoSchema,
  FinalizeUploadInputSchema,
  MAX_SOURCE_BYTE_SIZE,
  MediaQueueJobSchema,
  UPLOAD_CONTENT_TYPES,
  UPLOAD_INTENT_TTL_SECONDS,
  type CommissionAssetDto,
  type MediaQueueJob,
} from "@forma/contracts/commission"

import { resolveCommissions } from "../../lib/commissions/container"
import { hasMatchingCustomerLink } from "../../lib/commissions/customer-link"
import { digestsMatch } from "../../lib/commissions/snapshot"
import { verifyIntentToken } from "../../lib/media/intent-token"
import {
  resolveIntentSecret,
  resolveMediaQueue,
  resolveMediaStorage,
} from "../../lib/media"
import { assertObjectKey, buildPreviewObjectKey, newNonce } from "../../lib/media/upload-keys"
import { assertActorMayRequestRole } from "../../lib/media/upload-policy"
import type {
  CommissionActor,
  CommissionAssetRow,
} from "../../modules/commissions/service"

export type FinalizeUploadWorkflowInput = {
  commission_id: string
  asset_id: string
  actor: CommissionActor
  claim: {
    claimed_byte_size: number
    client_sha256_claim?: string
  }
}

export type FinalizeUploadWorkflowOutput = {
  asset: CommissionAssetDto
  /** True when the claim had already been finalized: a replay, not an error. */
  already_finalized: boolean
  job_id: string | null
}

function conflict(code: string): never {
  throw new MedusaError(MedusaError.Types.CONFLICT, code)
}

const ALREADY_FINALIZED_STATES: CommissionAssetRow["state"][] = [
  "processing",
  "available",
  "rejected",
]

/**
 * Turn a completed browser PUT into a quarantined object and a worker job.
 *
 * The order matters and is the whole security story:
 *
 * 1. claim the intent (CAS `intent → uploaded`) so a replayed or late call dies
 *    here rather than producing a second job;
 * 2. prove the object came through *this* intent — the token we minted is in the
 *    object's metadata;
 * 3. measure the bytes ourselves: size cap, declared content type and SHA-256
 *    all come from the stored object, never from the request body;
 * 4. only then copy to quarantine and enqueue.
 *
 * There is no compensation. A failure after the copy leaves the asset in
 * `uploaded`, which the expiry sweep resolves; removing the row would lose the
 * record of what happened.
 */
const finalizeStep = createStep(
  "finalize-commission-upload",
  async (
    input: FinalizeUploadWorkflowInput,
    { container }
  ): Promise<StepResponse<FinalizeUploadWorkflowOutput>> => {
    const parsed = FinalizeUploadInputSchema.safeParse(input.claim)
    if (!parsed.success) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "Invalid finalize claim")
    }
    const claim = parsed.data

    const service = resolveCommissions(container)
    const asset = await service.retrieveAssetOrThrow(input.asset_id)

    // A foreign asset id answers exactly like a missing one.
    if (asset.commission_id !== input.commission_id) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, "ASSET_NOT_FOUND")
    }
    const commission = await service.retrieveCommissionOrThrow(input.commission_id)
    if (input.actor.kind === "customer" && input.actor.id !== commission.owner_customer_id) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, "ASSET_NOT_FOUND")
    }
    if (
      input.actor.kind === "customer" &&
      !(await hasMatchingCustomerLink(container, commission))
    ) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, "ASSET_NOT_FOUND")
    }
    assertActorMayRequestRole(input.actor, asset.role)

    const toDto = (row: CommissionAssetRow): CommissionAssetDto =>
      CommissionAssetDtoSchema.parse({
        id: row.id,
        public_asset_id: row.public_asset_id,
        role: row.role,
        display_filename: row.display_filename,
        content_type: row.content_type,
        state: row.state,
        virus_scan_state: row.virus_scan_state,
        byte_size: row.byte_size,
        finalized_at: row.finalized_at ? row.finalized_at.toISOString() : null,
        // The row's own timestamp, not "now": the same asset must answer with
        // the same created_at here and in the detail DTO (dto.ts).
        created_at: new Date(
          (row as CommissionAssetRow & { created_at?: Date }).created_at ?? Date.now()
        ).toISOString(),
        marketing_consent_version: row.marketing_consent_version,
        marketing_published_at: row.marketing_published_at
          ? row.marketing_published_at.toISOString()
          : null,
      })

    if (ALREADY_FINALIZED_STATES.includes(asset.state)) {
      // A replay must still agree with the bytes the server measured; otherwise
      // the caller gets 200 for a claim the stored object contradicts
      // (§8.7.3 B: 200 when the sha256 matches, 409 otherwise).
      if (
        input.claim.client_sha256_claim &&
        asset.sha256 &&
        !digestsMatch(input.claim.client_sha256_claim, asset.sha256)
      ) {
        conflict("CHECKSUM_MISMATCH")
      }
      return new StepResponse({
        asset: toDto(asset),
        already_finalized: true,
        job_id: null,
      })
    }
    if (asset.state === "expired" || asset.state === "deleted") conflict("ASSET_EXPIRED")

    if (!asset.staging_key || !asset.quarantine_key) conflict("ASSET_INTENT_INCOMPLETE")

    // 1. Claim. `uploaded` means a previous attempt already claimed and failed
    //    later; the copy and enqueue are idempotent, so continue from there.
    let current = asset
    if (asset.state === "intent") {
      current = await service.claimAssetFinalize({
        asset_id: asset.id,
        commission_id: asset.commission_id,
        claimed_byte_size: claim.claimed_byte_size,
      })
    } else if (asset.state !== "uploaded") {
      conflict("ASSET_NOT_FINALIZABLE")
    }

    const storage = resolveMediaStorage(container)

    // 2. The object must exist in staging and must carry the intent we minted.
    const head = await storage.head("staging", asset.staging_key)
    if (!head) conflict("OBJECT_MISSING")

    const intentExpiresAt = asset.intent_expires_at ?? new Date(0)
    const tokenOk = verifyIntentToken(head.metadata.intent, {
      secret: resolveIntentSecret(container),
      assetId: asset.id,
      objectKey: asset.staging_key,
      expiresAt: intentExpiresAt,
    })
    if (!tokenOk) conflict("INTENT_TOKEN_MISMATCH")
    if (intentExpiresAt.getTime() < Date.now()) conflict("INTENT_EXPIRED")

    // 3. Measured truth. A signed URL cannot cap the body, so this is where the
    //    size ceiling is actually enforced.
    if (head.byteSize <= 0 || head.byteSize > MAX_SOURCE_BYTE_SIZE) conflict("BYTE_SIZE_MISMATCH")
    if (head.byteSize !== claim.claimed_byte_size || head.byteSize !== asset.claimed_byte_size) {
      conflict("BYTE_SIZE_MISMATCH")
    }
    if (head.contentType && head.contentType !== asset.content_type) {
      conflict("CONTENT_TYPE_MISMATCH")
    }

    const bytes = await storage.read("staging", asset.staging_key, {
      maxBytes: MAX_SOURCE_BYTE_SIZE,
    })
    const sha256 = createHash("sha256").update(bytes).digest("hex")
    if (claim.client_sha256_claim && !digestsMatch(claim.client_sha256_claim, sha256)) {
      conflict("CHECKSUM_MISMATCH")
    }

    // 4. Quarantine copy, then the job.
    if (!(UPLOAD_CONTENT_TYPES as readonly string[]).includes(asset.content_type)) {
      conflict("CONTENT_TYPE_MISMATCH")
    }
    const contentType = asset.content_type as (typeof UPLOAD_CONTENT_TYPES)[number]

    await storage.put("quarantine", asset.quarantine_key, bytes, contentType, {
      intent: head.metadata.intent ?? "",
      "claimed-bytes": String(asset.claimed_byte_size),
      sha256,
    })

    /**
     * The normalized preview is the marketing derivative (§9.6 item 2355,
     * D-39). Its key is minted here under `_previews/<public_asset_id>/`, never
     * the commission's container: a published preview is served through a signed
     * URL whose path is the key, and the commission id must not travel with it.
     * The PUT is signed against the quarantine bucket so the worker needs no
     * credential of its own; the signature is carried in the job, never stored.
     */
    const quarantine = assertObjectKey(asset.quarantine_key, {
      ownerId: asset.commission_id,
      module: "commissions",
    })
    const previewKey = buildPreviewObjectKey({
      publicAssetId: quarantine.publicAssetId,
      nonce: newNonce(),
    })
    const previewPut = await storage.signQuarantinePut({
      key: previewKey,
      contentType: "image/webp",
      expiresInSeconds: UPLOAD_INTENT_TTL_SECONDS,
    })

    const job = MediaQueueJobSchema.parse({
      job_id: randomUUID(),
      asset_id: asset.id,
      module: "commissions",
      owner_id: asset.commission_id,
      kind: asset.role,
      object_key: asset.quarantine_key,
      sha256,
      byte_size: bytes.byteLength,
      declared_content_type: contentType,
      preview_put: {
        key: previewKey,
        url: previewPut.url,
        headers: previewPut.headers,
        expires_at: previewPut.expiresAt.toISOString(),
      },
    } satisfies MediaQueueJob)

    const jobId = await resolveMediaQueue(container).enqueue(job)

    // The staging copy is a browser-uploaded duplicate once quarantine holds the
    // verified bytes. Deleting it is best-effort: the upload signer key may not
    // carry DeleteObject, and a leftover staging object expires with the intent.
    // `purge`, not `remove`: the buckets are versioned, and a plain DeleteObject
    // only writes a delete marker — the customer's original photograph stayed
    // readable by version id while every listing reported the key gone.
    try {
      await storage.purge("staging", asset.staging_key)
    } catch {
      // Intentionally swallowed; see above.
    }

    const queued = await service.markAssetQueued({
      asset_id: asset.id,
      commission_id: asset.commission_id,
      byte_size: bytes.byteLength,
      sha256,
      client_sha256_claim: claim.client_sha256_claim ?? null,
    })

    return new StepResponse({
      asset: toDto(queued),
      already_finalized: false,
      job_id: jobId,
    })
  }
)

export const finalizeUploadWorkflow = createWorkflow(
  "finalize-commission-upload",
  (input: FinalizeUploadWorkflowInput) => {
    const result = finalizeStep(input)
    return new WorkflowResponse(result)
  }
)

export default finalizeUploadWorkflow
