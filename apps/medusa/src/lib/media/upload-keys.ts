import { randomBytes, randomUUID } from "node:crypto"

import { PRIVATE_OBJECT_KEY_PATTERN, UPLOAD_CONTENT_TYPES } from "@forma/contracts/commission"

/**
 * Private object keys (§8.7.3 A1).
 *
 * Keys are generated here and nowhere else: never from a filename, a display
 * name, an email or any other customer-controlled string. A key carries the
 * module, the owning aggregate, the opaque public asset id and a random nonce,
 * which is what lets the worker re-derive ownership from the key alone.
 *
 * The worker parses the same pattern from its own package
 * (`apps/private-media-worker/src/keys.ts`); the shared pattern constant in
 * `@forma/contracts` is the reference both sides are checked against.
 */

/** Content types we accept for private uploads, mapped to the key's extension. */
export const IMAGE_EXTENSION_BY_CONTENT_TYPE: Readonly<Record<string, string>> =
  Object.freeze({
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
  })

export type PrivateModule = "commissions"

export type ObjectKeyParts = {
  module: PrivateModule
  ownerId: string
  publicAssetId: string
  nonce: string
  extension: string
}

export class ObjectKeyError extends Error {
  constructor(message: "UNSUPPORTED_CONTENT_TYPE" | "BAD_OWNER" | "BAD_KEY" | "KEY_OWNER_MISMATCH") {
    super(message)
    this.name = "ObjectKeyError"
  }
}

export function extensionForContentType(contentType: string): string {
  if (!(UPLOAD_CONTENT_TYPES as readonly string[]).includes(contentType)) {
    throw new ObjectKeyError("UNSUPPORTED_CONTENT_TYPE")
  }
  return IMAGE_EXTENSION_BY_CONTENT_TYPE[contentType]
}

/** 22 base64url characters — the nonce width the worker's parser expects. */
export function newNonce(): string {
  return randomBytes(16).toString("base64url")
}

export function newPublicAssetId(): string {
  return randomUUID()
}

export function buildObjectKey(parts: ObjectKeyParts): string {
  if (!/^[A-Za-z0-9_]{1,64}$/.test(parts.ownerId)) {
    throw new ObjectKeyError("BAD_OWNER")
  }
  const key = `v1/${parts.module}/${parts.ownerId}/${parts.publicAssetId}/${parts.nonce}.${parts.extension}`
  if (key.length > 512) throw new ObjectKeyError("BAD_KEY")
  return key
}

/**
 * The marketing derivative's key (§9.6 item 2355, D-39).
 *
 * Deliberately **not** under the commission's container. A published preview is
 * served to anonymous visitors through a 300 s signed URL, and that URL's path
 * *is* the object key — so a key minted under `v1/commissions/<commission_id>/`
 * would hand every visitor the internal commission id that the gallery response
 * deliberately withholds, letting tiles be grouped by commission and counted per
 * customer. `v1/commissions/_previews/<public_asset_id>/…` names only the opaque
 * id that is already public, and still sits under the reconciler's prefix.
 */
export function buildPreviewObjectKey(parts: { publicAssetId: string; nonce: string }): string {
  const key = `v1/commissions/_previews/${parts.publicAssetId}/${parts.nonce}.webp`
  if (key.length > 512) throw new ObjectKeyError("BAD_KEY")
  return key
}

/**
 * Staging and quarantine keys for one upload.
 *
 * Both buckets use a distinct nonce, so a leaked staging key says nothing about
 * the quarantined copy's location — and a copied object can never be confused
 * with the original the browser uploaded.
 */
export function buildUploadKeys(input: {
  ownerId: string
  contentType: string
  publicAssetId?: string
}): {
  publicAssetId: string
  stagingKey: string
  quarantineKey: string
} {
  const extension = extensionForContentType(input.contentType)
  const publicAssetId = input.publicAssetId ?? newPublicAssetId()

  return {
    publicAssetId,
    stagingKey: buildObjectKey({
      module: "commissions",
      ownerId: input.ownerId,
      publicAssetId,
      nonce: newNonce(),
      extension,
    }),
    quarantineKey: buildObjectKey({
      module: "commissions",
      ownerId: input.ownerId,
      publicAssetId,
      nonce: newNonce(),
      extension,
    }),
  }
}

/** Parses a key and asserts it belongs to the expected module and owner. */
export function assertObjectKey(
  key: string,
  expected: { ownerId: string; module?: PrivateModule }
): ObjectKeyParts {
  const match = PRIVATE_OBJECT_KEY_PATTERN.exec(key)
  if (!match) throw new ObjectKeyError("BAD_KEY")
  const [, module, ownerId, publicAssetId, nonce, extension] = match
  if (
    module !== (expected.module ?? "commissions") ||
    ownerId !== expected.ownerId ||
    !publicAssetId ||
    !nonce ||
    !extension
  ) {
    throw new ObjectKeyError("KEY_OWNER_MISMATCH")
  }
  return {
    module: module as PrivateModule,
    ownerId,
    publicAssetId,
    nonce,
    extension,
  }
}
