/**
 * What a signed-in customer may download, and under which name (§8.7.3 C,
 * D-1 hybrid: proxy proofs and models, sign only thumbnails).
 *
 * Pure on purpose: the route that calls this needs a database, a request and a
 * storage credential, while every decision here — ownership, the Module Link,
 * lifecycle state, the MIME allowlist, the response filename — is a comparison
 * over the row. Splitting it out is what lets `verify:commissions` prove the
 * refusals against real rows without a bucket.
 *
 * Nothing here reads `display_filename`. The customer's own filename is
 * attacker-controlled text that was stored for display only; the browser-facing
 * name is composed from the role and the proof revision, so no header, log or
 * saved file ever carries customer text.
 */

/** Raster only, fixed at the boundary: the browser gets one of three types. */
export const DELIVERABLE_CONTENT_TYPES: Readonly<Record<string, string>> = Object.freeze({
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
})

export type DeliverableContentType = keyof typeof DELIVERABLE_CONTENT_TYPES

export type DeliveryAssetRow = {
  id: string
  public_asset_id: string
  commission_id: string
  role: string
  state: string
  content_type: string
  quarantine_key: string | null
  public_derivative_key: string | null
  /** Measured by finalize; also the read cap. */
  byte_size: number | null
  proof_revision: number | null
}

export type DeliveryCommissionRow = {
  id: string
  owner_customer_id: string
}

export type AssetDeliveryRefusal =
  /** Missing, foreign, dangling link — one answer for all three. */
  | "ASSET_NOT_FOUND"
  /** Not `available` yet, or retired by the retention sweep. */
  | "ASSET_NOT_AVAILABLE"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "ASSET_OBJECT_MISSING"

export type AssetDelivery =
  | {
      ok: true
      key: string
      content_type: DeliverableContentType
      /** Composed server-side, never the stored display name. */
      filename: string
      /** The finalize-measured size, used as the read cap. `null` for a legacy row. */
      byte_size: number | null
    }
  | { ok: false; refusal: AssetDeliveryRefusal }

/**
 * Order of the checks is the security property:
 *
 * 1. ownership and the Commission↔Customer link, before anything that could
 *    differ between "not yours" and "not ready" — otherwise the state code
 *    becomes an oracle for a commission the caller cannot read;
 * 2. lifecycle state, so a quarantined or rejected object is never delivered;
 * 3. the object key and the MIME allowlist, which are about the bytes;
 * 4. the filename, which is output, not a decision.
 */
export function resolveDeliverableAsset(input: {
  asset: DeliveryAssetRow
  commission: DeliveryCommissionRow
  customerId: string
  linkMatched: boolean
}): AssetDelivery {
  const { asset, commission, customerId, linkMatched } = input

  if (
    asset.commission_id !== commission.id ||
    commission.owner_customer_id !== customerId ||
    !linkMatched
  ) {
    return { ok: false, refusal: "ASSET_NOT_FOUND" }
  }

  if (asset.state !== "available") {
    return { ok: false, refusal: "ASSET_NOT_AVAILABLE" }
  }

  // The marketing derivative is only ever a fallback for an asset whose
  // quarantined original is gone; both are private and neither is a filename.
  const key = asset.quarantine_key ?? asset.public_derivative_key
  if (!key) return { ok: false, refusal: "ASSET_OBJECT_MISSING" }

  const extension = DELIVERABLE_CONTENT_TYPES[asset.content_type]
  if (!extension) return { ok: false, refusal: "UNSUPPORTED_MEDIA_TYPE" }

  return {
    ok: true,
    key,
    content_type: asset.content_type as DeliverableContentType,
    filename: deliveryFilename(asset.role, asset.proof_revision, extension),
    byte_size: asset.byte_size,
  }
}

/** `forma-proof-r3.png` / `forma-source-photo.png` — ASCII, no customer text. */
export function deliveryFilename(
  role: string,
  proofRevision: number | null,
  extension: string
): string {
  const safeRole = /^[a-z_]{1,24}$/.test(role) ? role.replace(/_/g, "-") : "asset"
  const revision =
    role === "proof" && typeof proofRevision === "number" && proofRevision >= 0
      ? `-r${proofRevision}`
      : ""
  return `forma-${safeRole}${revision}.${extension}`
}
