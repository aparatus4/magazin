import {
  StepResponse,
  createStep,
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"

import {
  CommissionAssetDtoSchema,
  CreateCommissionUploadIntentSchema,
  MAX_SOURCE_BYTE_SIZE,
  UPLOAD_INTENT_TTL_SECONDS,
  type CommissionAssetDto,
  type CommissionUploadIntent,
} from "@forma/contracts/commission"

import { resolveCommissions } from "../../lib/commissions/container"
import {
  buildUploadKeys,
  extensionForContentType,
} from "../../lib/media/upload-keys"
import { mintIntentToken } from "../../lib/media/intent-token"
import { resolveIntentSecret, resolveMediaStorage } from "../../lib/media"
import {
  decideUploadQuota,
  quotaExceeded,
  quotaWindowStart,
} from "../../lib/media/upload-quota"
import { assertUploadAllowed } from "../../lib/media/upload-policy"
import { hasMatchingCustomerLink } from "../../lib/commissions/customer-link"
import {
  isSupportedMarketingConsentVersion,
  isSupportedSourcePhotoConsentVersion,
} from "../../config/commission-consent"
import type {
  CommissionActor,
  CommissionAssetRow,
} from "../../modules/commissions/service"

export type CreateUploadIntentWorkflowInput = {
  commission_id: string
  /** Derived from `req.auth_context`; never accepted from the body. */
  actor: CommissionActor
  request: {
    role: "source_photo" | "proof" | "final"
    content_type: string
    display_filename: string
    claimed_byte_size: number
  }
  /** Required for a customer's source photo: the exact consent text accepted. */
  source_photo_consent?: { consent_version: string } | null
  /**
   * Optional, separate permission to keep the photographs past retention and
   * show the piece in the studio's portfolio and marketing (§11 D-35). Never
   * implied by the likeness consent above.
   */
  marketing_consent?: { consent_version: string } | null
}

export type CreateUploadIntentWorkflowOutput = {
  asset: CommissionAssetDto
  intent: CommissionUploadIntent
}

function invalid(detail: string): never {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, detail)
}

/**
 * One upload intent: validate, authorize, reserve a row, sign one PUT.
 *
 * All of it runs in a single step on purpose. The row is created before the
 * signature exists, and a signature failure leaves an `intent` row that the
 * expiry sweep (`delete-expired-assets`) cleans up — deleting the row on a
 * network error would erase the only evidence that the attempt happened.
 */
const createIntentStep = createStep(
  "create-commission-upload-intent",
  async (
    input: CreateUploadIntentWorkflowInput,
    { container }
  ): Promise<StepResponse<CreateUploadIntentWorkflowOutput>> => {
    const parsed = CreateCommissionUploadIntentSchema.safeParse(input.request)
    if (!parsed.success) {
      invalid(
        `Invalid upload intent: ${parsed.error.issues
          .map((issue) => `${issue.path.join(".")} ${issue.message}`)
          .join("; ")}`
      )
    }
    const request = parsed.data

    const service = resolveCommissions(container)
    const commission = await service.retrieveCommissionOrThrow(input.commission_id)

    // Ownership and state, before anything is written or signed.
    assertUploadAllowed({ actor: input.actor, commission, role: request.role })
    // §8.7.3 G2: a customer's access needs the link beside the index.
    if (
      input.actor.kind === "customer" &&
      !(await hasMatchingCustomerLink(container, commission))
    ) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, "COMMISSION_NOT_FOUND")
    }

    if (request.role === "source_photo" && input.actor.kind === "customer") {
      if (!input.source_photo_consent?.consent_version) {
        invalid("Source photo consent is required")
      }
    }

    // Recorded consent is only meaningful if the words it names still exist.
    // Refusing an unknown version is what stops a copy change on one side of the
    // wire from being stored as consent the customer never read (D-35).
    if (
      request.role === "source_photo" &&
      input.source_photo_consent &&
      !isSupportedSourcePhotoConsentVersion(input.source_photo_consent.consent_version)
    ) {
      invalid("CONSENT_VERSION_UNSUPPORTED")
    }
    if (
      input.marketing_consent &&
      !isSupportedMarketingConsentVersion(input.marketing_consent.consent_version)
    ) {
      invalid("MARKETING_CONSENT_VERSION_UNSUPPORTED")
    }
    const marketingConsentAt =
      request.role === "source_photo" && input.marketing_consent ? new Date() : null

    // §8.7.3 I: a customer's own photographs are metered — 500 MiB and 40 objects
    // per UTC day. Checked before a row exists, so a refused intent costs nothing
    // and cannot be retried into existence by a Race against the expiry sweep.
    // Staff proofs and finals are studio work, not customer uploads, and are not
    // metered against the commission's owner.
    const meterUploads = input.actor.kind === "customer" && request.role === "source_photo"
    const now = new Date()
    if (meterUploads) {
      const usage = await service.ownerUploadUsage({
        owner_customer_id: commission.owner_customer_id,
        since: quotaWindowStart(now),
      })
      const quota = decideUploadQuota({
        usage,
        requested_bytes: Math.min(request.claimed_byte_size, MAX_SOURCE_BYTE_SIZE),
        now,
      })
      if (!quota.allowed) throw quotaExceeded(quota)
    }
    // Server-generated keys: the display filename never becomes a path.
    const keys = buildUploadKeys({
      ownerId: commission.id,
      contentType: request.content_type,
    })

    const intentExpiresAt = new Date(Date.now() + UPLOAD_INTENT_TTL_SECONDS * 1000)

    const asset: CommissionAssetRow = await service.createUploadIntent({
      commission_id: commission.id,
      role: request.role,
      display_filename: request.display_filename,
      content_type: request.content_type,
      claimed_byte_size: Math.min(request.claimed_byte_size, MAX_SOURCE_BYTE_SIZE),
      staging_key: keys.stagingKey,
      quarantine_key: keys.quarantineKey,
      public_asset_id: keys.publicAssetId,
      intent_expires_at: intentExpiresAt,
      consent_version:
        request.role === "source_photo" ? input.source_photo_consent?.consent_version ?? null : null,
      consent_at: request.role === "source_photo" && input.source_photo_consent ? new Date() : null,
      marketing_consent_version: marketingConsentAt
        ? input.marketing_consent?.consent_version ?? null
        : null,
      marketing_consent_at: marketingConsentAt,
      retention_deadline: null,
      // The service re-checks under an advisory lock, because this read and the
      // insert above are not atomic on their own.
      ...(meterUploads ? { enforce_quota: { now } } : {}),
    })

    const storage = resolveMediaStorage(container)
    const token = mintIntentToken({
      secret: resolveIntentSecret(container),
      assetId: asset.id,
      objectKey: keys.stagingKey,
      expiresAt: intentExpiresAt,
    })

    const signed = await storage.signStagingPut({
      key: keys.stagingKey,
      contentType: request.content_type,
      claimedByteSize: asset.claimed_byte_size,
      intentToken: token,
    })

    // The contract tolerates `http://` on loopback so a local bucket works
    // without a certificate. A deployed host must never hand a browser a plain
    // HTTP upload URL, whatever the endpoint is misconfigured to say.
    if (process.env.NODE_ENV === "production" && !signed.url.startsWith("https://")) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "UPLOAD_URL_INSECURE")
    }

    const intent: CommissionUploadIntent = {
      asset_id: asset.id,
      upload_url: signed.url,
      upload_token: token,
      required_headers: {
        "content-type": request.content_type,
        "if-none-match": "*",
        "x-amz-meta-intent": token,
      },
      max_bytes: asset.claimed_byte_size,
      expires_at: signed.expiresAt.toISOString(),
    }

    return new StepResponse({
      asset: CommissionAssetDtoSchema.parse({
        id: asset.id,
        public_asset_id: asset.public_asset_id,
        role: asset.role,
        display_filename: asset.display_filename,
        content_type: asset.content_type,
        state: asset.state,
        virus_scan_state: asset.virus_scan_state,
        byte_size: asset.byte_size,
        finalized_at: asset.finalized_at ? asset.finalized_at.toISOString() : null,
        // The row's real timestamp, so the same asset answers with the same
        // created_at here and in the detail DTO (lib/commissions/dto.ts).
        created_at: new Date(
          (asset as CommissionAssetRow & { created_at?: Date }).created_at ?? Date.now()
        ).toISOString(),
        marketing_consent_version: asset.marketing_consent_version,
        marketing_published_at: asset.marketing_published_at
          ? asset.marketing_published_at.toISOString()
          : null,
      }),
      intent,
    })
  }
)

export const createUploadIntentWorkflow = createWorkflow(
  "create-commission-upload-intent",
  (input: CreateUploadIntentWorkflowInput) => {
    const result = createIntentStep(input)
    return new WorkflowResponse(result)
  }
)

export default createUploadIntentWorkflow
