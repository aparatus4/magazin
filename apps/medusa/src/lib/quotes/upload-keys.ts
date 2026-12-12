import { randomBytes, randomUUID } from "node:crypto"

import {
  PRIVATE_OBJECT_KEY_PATTERN,
} from "@forma/contracts/commission"
import {
  QUOTE_MESH_EXTENSIONS,
  canonicalModelContentType,
  type QuoteMeshExtension,
} from "@forma/contracts/quote"

/**
 * Private object keys for a quote's model files (§8.7.3 A1, §9.7 item 2563).
 *
 * The shape is the one `PRIVATE_OBJECT_KEY_PATTERN` already accepts —
 * `v1/{module}/{owner}/{public_asset_id}/{nonce}.{extension}` — generated here
 * and nowhere else. The customer's filename never contributes a path segment,
 * and the staging and quarantine copies get distinct nonces so a leaked staging
 * key says nothing about where the quarantined bytes live.
 */

export class QuoteObjectKeyError extends Error {
  constructor(message: "BAD_OWNER" | "BAD_KEY") {
    super(message)
    this.name = "QuoteObjectKeyError"
  }
}

/** 22 base64url characters, the width the shared key pattern requires. */
export function newNonce(): string {
  return randomBytes(16).toString("base64url")
}

export function newPublicAssetId(): string {
  return randomUUID()
}

export function isQuoteMeshExtension(value: string): value is QuoteMeshExtension {
  return (QUOTE_MESH_EXTENSIONS as readonly string[]).includes(value)
}

/**
 * One key under the quote's own container. `extension` is the allowlisted
 * format — never a filename suffix taken from the browser.
 */
export function buildQuoteObjectKey(parts: {
  quoteId: string
  publicAssetId: string
  nonce: string
  extension: QuoteMeshExtension
}): string {
  if (!/^[A-Za-z0-9_]{1,64}$/.test(parts.quoteId)) {
    throw new QuoteObjectKeyError("BAD_OWNER")
  }
  const key = `v1/quotes/${parts.quoteId}/${parts.publicAssetId}/${parts.nonce}.${parts.extension}`
  if (!PRIVATE_OBJECT_KEY_PATTERN.test(key) || key.length > 512) {
    throw new QuoteObjectKeyError("BAD_KEY")
  }
  return key
}

/** Staging and quarantine keys for one upload, plus the opaque public id. */
export function buildQuoteUploadKeys(input: {
  quoteId: string
  extension: QuoteMeshExtension
  publicAssetId?: string
}): {
  publicAssetId: string
  stagingKey: string
  quarantineKey: string
  contentType: string
} {
  const publicAssetId = input.publicAssetId ?? newPublicAssetId()

  return {
    publicAssetId,
    stagingKey: buildQuoteObjectKey({
      quoteId: input.quoteId,
      publicAssetId,
      nonce: newNonce(),
      extension: input.extension,
    }),
    quarantineKey: buildQuoteObjectKey({
      quoteId: input.quoteId,
      publicAssetId,
      nonce: newNonce(),
      extension: input.extension,
    }),
    contentType: canonicalModelContentType(input.extension),
  }
}
