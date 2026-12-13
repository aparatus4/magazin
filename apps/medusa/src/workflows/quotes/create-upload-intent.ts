import {
  StepResponse,
  createStep,
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"

import { UPLOAD_INTENT_TTL_SECONDS } from "@forma/contracts/commission"
import {
  CreateUploadIntentSchema,
  canonicalModelContentType,
  resolveQuoteOptions,
  type CreateUploadIntentInput,
  type UploadIntent,
} from "@forma/contracts/quote"

import { resolveQuotes } from "../../lib/quotes/container"
import { readQuoteCapabilities } from "../../lib/quotes/capabilities"
import { sanitizeDisplayFilename } from "../../lib/quotes/filename"
import { buildQuoteUploadKeys } from "../../lib/quotes/upload-keys"
import { mintIntentToken } from "../../lib/media/intent-token"
import { resolveIntentSecret, resolveMediaStorage } from "../../lib/media"
import type {
  QuoteActor,
  QuoteAssetRow,
  QuoteRow,
} from "../../modules/quotes/service"

export type CreateQuoteUploadIntentWorkflowInput = {
  quote_id: string
  /** Derived from `req.auth_context`; never accepted from the body. */
  actor: QuoteActor
  request: CreateUploadIntentInput
  /** A label only; sanitised before it is stored. */
  display_filename: string
}

export type CreateQuoteUploadIntentWorkflowOutput = {
  asset: QuoteAssetRow
  intent: UploadIntent
}

function invalid(code: string): never {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, code)
}

/**
 * One upload intent: validate the option set, authorise, reserve a row, sign
 * exactly one PUT (§9.7 items 2563/2586).
 *
 * The row is created before the signature exists on purpose: a signing failure
 * leaves an `intent` row that the expiry sweep cleans up, whereas deleting it
 * would erase the evidence that the attempt happened.
 *
 * The browser chooses neither the bucket, the key, the content type nor the
 * revision. `declared_content_type` is accepted as a claim and compared with
 * the canonical table; the body of the PUT is measured again at finalize.
 */
const createIntentStep = createStep(
  "create-quote-upload-intent",
  async (
    input: CreateQuoteUploadIntentWorkflowInput,
    { container },
  ): Promise<StepResponse<CreateQuoteUploadIntentWorkflowOutput>> => {
    const parsed = CreateUploadIntentSchema.safeParse(input.request)
    if (!parsed.success) {
      invalid(
        `INVALID_UPLOAD_INTENT: ${parsed.error.issues
          .map((issue) => `${issue.path.join(".")} ${issue.message}`)
          .join("; ")}`,
      )
    }
    const request = parsed.data

    let displayFilename: string
    try {
      displayFilename = sanitizeDisplayFilename(input.display_filename)
    } catch {
      invalid("INVALID_FILENAME")
    }

    const service = resolveQuotes(container)
    const quote: QuoteRow = await service.retrieveQuoteOrThrow(input.quote_id)

    if (input.actor.kind === "customer" && input.actor.id !== quote.owner_customer_id) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, "QUOTE_NOT_FOUND")
    }

    // The process the quote was opened on decides which formats are accepted.
    const resolution = resolveQuoteOptions(
      {
        process_key: quote.process_key,
        material_key: quote.material_key,
        finish_key: quote.finish_key,
        infill_percent: quote.infill_percent ?? undefined,
        layer_height_mm: quote.layer_height_mm ?? undefined,
      },
      readQuoteCapabilities(),
    )
    if (!resolution.ok) invalid(resolution.code)
    if (!resolution.process.extensions.includes(request.extension)) {
      invalid("EXTENSION_NOT_ALLOWED")
    }

    const contentType = canonicalModelContentType(request.extension)
    if (request.declared_content_type && request.declared_content_type !== contentType) {
      invalid("CONTENT_TYPE_MISMATCH")
    }

    // Server-generated keys: the display name never becomes a path.
    const keys = buildQuoteUploadKeys({
      quoteId: quote.id,
      extension: request.extension,
    })
    const intentExpiresAt = new Date(Date.now() + UPLOAD_INTENT_TTL_SECONDS * 1000)

    const { asset } = await service.createUploadIntent({
      quote_id: quote.id,
      actor: input.actor,
      extension: request.extension,
      declared_content_type: contentType,
      original_filename: displayFilename,
      claimed_byte_size: request.byte_size,
      client_sha256_claim: request.client_sha256 ?? null,
      public_asset_id: keys.publicAssetId,
      staging_key: keys.stagingKey,
      quarantine_key: keys.quarantineKey,
      intent_expires_at: intentExpiresAt,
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
      contentType,
      claimedByteSize: asset.claimed_byte_size,
      intentToken: token,
    })

    // The contract tolerates `http://` on loopback so the dev gateway works
    // without a certificate; a deployed host must never hand a browser a plain
    // HTTP upload URL.
    if (process.env.NODE_ENV === "production" && !signed.url.startsWith("https://")) {
      invalid("UPLOAD_URL_INSECURE")
    }

    const intent: UploadIntent = {
      asset_id: asset.id,
      upload_url: signed.url,
      upload_token: token,
      required_headers: {
        "content-type": contentType,
        "if-none-match": "*",
        "x-amz-meta-intent": token,
      },
      max_bytes: asset.claimed_byte_size,
      expires_at: signed.expiresAt.toISOString(),
    }

    return new StepResponse({ asset, intent })
  },
)

export const createQuoteUploadIntentWorkflow = createWorkflow(
  "create-quote-upload-intent",
  (input: CreateQuoteUploadIntentWorkflowInput) => {
    const result = createIntentStep(input)
    return new WorkflowResponse(result)
  },
)

export default createQuoteUploadIntentWorkflow
