/**
 * The publication gate's decisions, in one pure module (§9.6 item 2355,
 * §11 D-39).
 *
 * Nothing here reads `process.env`, imports Medusa or touches a repository:
 * the service, the routes and the verifier all need the same answers, and the
 * answers are what matter — *may this asset be shown?* and *is it still shown?*
 *
 * Two rules are load-bearing and easy to get wrong:
 *
 * 1. **Consent is the asset's own.** A promotional permission is per
 *    photograph. A commission with one consented photo publishes that photo
 *    and no other, so nothing here ever looks at a sibling row.
 * 2. **`preview_key` is not publication.** It says a derivative exists;
 *    `public_derivative_key` says it is published. Conflating them is what
 *    published unconsented photographs before this gate existed.
 */

export type MarketingAssetFacts = {
  state: string
  marketing_consent_version: string | null
  preview_key: string | null
  public_derivative_key: string | null
  marketing_published_at: Date | null
}

export type MarketingRefusalCode =
  | "ASSET_NOT_AVAILABLE"
  | "MARKETING_CONSENT_REQUIRED"
  | "MARKETING_CONSENT_UNSUPPORTED"
  | "PREVIEW_UNAVAILABLE"
  /** Backstop for a caller that bypassed the route's own ≤60-character rule. */
  | "INVALID_DISPLAY_NAME"

export type MarketingPublishDecision =
  | { kind: "refuse"; code: MarketingRefusalCode }
  /** Already published: answer the row, write no second event. */
  | { kind: "already_published" }
  | {
      kind: "publish"
      consent_version: string
      preview_key: string
      display_name: string | null
    }

export const MARKETING_DISPLAY_NAME_MAX = 60

/**
 * The customer's own attribution, trimmed and bounded.
 *
 * Empty means anonymous — not an empty string, so the gallery can render one
 * fallback (`display_name ?? "A portrait commission"`) instead of two states
 * that both look blank. `null` is returned for absent/blank; an over-long value
 * is the caller's refusal to raise, because the limit is shown on the form.
 */
export function normalizeMarketingDisplayName(
  value: string | null | undefined
): { ok: true; value: string | null } | { ok: false; code: "INVALID_DISPLAY_NAME" } {
  if (value === null || value === undefined) return { ok: true, value: null }
  const trimmed = value.trim()
  if (trimmed.length === 0) return { ok: true, value: null }
  if (trimmed.length > MARKETING_DISPLAY_NAME_MAX) {
    return { ok: false, code: "INVALID_DISPLAY_NAME" }
  }
  return { ok: true, value: trimmed }
}

/**
 * May this asset be published, and with what?
 *
 * Order: already published → state → consent recorded → consent version still
 * supported → derivative present. Refusing a replay before inspecting state
 * keeps a repeat publish free even if the row was later moved by an unrelated
 * process; every other refusal names exactly what is missing.
 */
export function decideMarketingPublication(input: {
  asset: MarketingAssetFacts
  display_name?: string | null
  isSupportedConsentVersion: (version: string) => boolean
}): MarketingPublishDecision {
  const { asset } = input

  if (asset.public_derivative_key !== null && asset.marketing_published_at !== null) {
    return { kind: "already_published" }
  }

  if (asset.state !== "available") return { kind: "refuse", code: "ASSET_NOT_AVAILABLE" }

  if (!asset.marketing_consent_version) {
    return { kind: "refuse", code: "MARKETING_CONSENT_REQUIRED" }
  }
  if (!input.isSupportedConsentVersion(asset.marketing_consent_version)) {
    return { kind: "refuse", code: "MARKETING_CONSENT_UNSUPPORTED" }
  }

  if (!asset.preview_key) return { kind: "refuse", code: "PREVIEW_UNAVAILABLE" }

  const displayName = normalizeMarketingDisplayName(input.display_name)
  if (!displayName.ok) return { kind: "refuse", code: displayName.code }

  return {
    kind: "publish",
    consent_version: asset.marketing_consent_version,
    preview_key: asset.preview_key,
    display_name: displayName.value,
  }
}

/**
 * What the public gallery may see.
 *
 * Withdrawn, tombstoned, expired and consented-but-unpublished rows all fail
 * here, and the predicate is the same one the thumbnail route uses, so a row
 * cannot be listed but not signable (or the reverse).
 */
export function isPubliclyPublished(asset: {
  state: string
  public_derivative_key: string | null
  marketing_published_at: Date | null
}): boolean {
  return (
    asset.state === "available" &&
    typeof asset.public_derivative_key === "string" &&
    asset.public_derivative_key.length > 0 &&
    asset.marketing_published_at !== null
  )
}

export type PublicGalleryItem = {
  public_asset_id: string
  display_name: string | null
  published_at: string
  role: string
  content_type: string
}

/**
 * The anonymous projection. No owner id, no commission id, no key, no
 * filename, no consent version — a URL built from `public_asset_id` names
 * nothing another system can dereference (§11 D-36).
 */
export function toPublicGalleryItem(asset: {
  public_asset_id: string
  role: string
  content_type: string
  marketing_display_name: string | null
  marketing_published_at: Date
}): PublicGalleryItem {
  return {
    public_asset_id: asset.public_asset_id,
    display_name: asset.marketing_display_name,
    published_at: asset.marketing_published_at.toISOString(),
    role: asset.role,
    content_type: asset.content_type,
  }
}

/** The gallery's hard ceiling: a bounded read, not "however many are published". */
export const PUBLIC_GALLERY_LIMIT = 60
