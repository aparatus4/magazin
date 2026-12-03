/**
 * Consent copy and the retention policy (§9.6 "Make consent/deletion
 * operational", §11 D-35).
 *
 * Two consents are recorded per source photograph and they mean different
 * things:
 *
 * - **likeness processing** is what the customer must accept to have a portrait
 *   sculpted at all. It expires with the retention window.
 * - **promotion** is optional and separate. It is the only thing that lets the
 *   studio keep the photographs past that window — in a portfolio, a
 *   presentation, a tradeshow sheet — and withdrawing it returns the asset to
 *   the ordinary window.
 *
 * The rendered copy of each consent lives in the storefront (`messages/*.json`)
 * because that is where a customer reads it. This module owns the *version*
 * string, which is the join key between the words shown and the record kept:
 * the storefront sends the version it rendered, and the Medusa boundary refuses
 * anything it does not recognise (`CONSENT_VERSION_UNSUPPORTED`). A copy change
 * therefore cannot ship silently — the form breaks until both sides are bumped
 * together, which is the failure we want.
 *
 * Nothing here reads `process.env` or imports `server-only`, so the verifier and
 * the workflows can both import it.
 */

export const SOURCE_PHOTO_CONSENT = {
  /** Bump with the copy in `apps/storefront/messages/*.json`. */
  version: "likeness-2026-12",
  text:
    "The photographs stay private: we use them only to sculpt the portrait and never publish them without a separate agreement. We do not email them and we do not use them in advertising.",
} as const

export const MARKETING_CONSENT = {
  version: "promotion-2026-12",
  text:
    "I allow the studio to keep my photographs after my portrait is delivered and to show the finished piece, and the reference photographs it was made from, in its portfolio, presentations and marketing material. I can withdraw this permission at any time; the photographs are then deleted in the ordinary retention window.",
} as const

/**
 * Every version whose recorded acceptance still counts as valid consent.
 *
 * A version is only removed from this list once the retention window of the
 * assets accepted under it has closed; until then those rows must keep
 * resolving, and a re-sent old version is refused rather than silently
 * re-stamped with the new text.
 */
export const SUPPORTED_SOURCE_PHOTO_CONSENT_VERSIONS = [
  SOURCE_PHOTO_CONSENT.version,
] as const

export const SUPPORTED_MARKETING_CONSENT_VERSIONS = [MARKETING_CONSENT.version] as const

export function isSupportedSourcePhotoConsentVersion(version: string): boolean {
  return (SUPPORTED_SOURCE_PHOTO_CONSENT_VERSIONS as readonly string[]).includes(version)
}

export function isSupportedMarketingConsentVersion(version: string): boolean {
  return (SUPPORTED_MARKETING_CONSENT_VERSIONS as readonly string[]).includes(version)
}

/* -------------------------------------------------------------------------- *
 * Retention
 * -------------------------------------------------------------------------- */

/**
 * The approved policy (§11 D-35):
 *
 * - photographs are kept for **up to 30 days after the commission reaches a
 *   terminal state** (`shipped` or `cancelled`);
 * - a customer who allowed promotional use is kept out of that sweep for as
 *   long as the permission stands;
 * - a deletion request deletes on request, without waiting for the window.
 *
 * The anchor is the terminal state, not the upload: a piece that takes six
 * weeks to sculpt would otherwise lose its reference photographs while it is
 * still being made.
 */
export const COMMISSION_RETENTION = {
  version: "retention-2026-12",
  anchor: "terminal_state",
  without_promotion_days: 30,
  with_promotion: "while_consent_stands",
} as const

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * The moment a terminal commission's assets become deletable.
 *
 * `null` means "no deadline": the customer allowed promotional use, so the
 * sweep must not take the asset however old the commission is. The sweep
 * re-checks the consent on the asset itself, so this is a coarse gate that a
 * later permission (or withdrawal) can adjust on the next tick.
 */
export function retentionDeadlineFor(
  terminalAt: Date,
  options: { promotionConsentActive: boolean }
): Date | null {
  if (options.promotionConsentActive) return null
  return new Date(terminalAt.getTime() + COMMISSION_RETENTION.without_promotion_days * DAY_MS)
}

/** A commission here can no longer change: the retention clock has started. */
export const TERMINAL_COMMISSION_STATUSES = ["shipped", "cancelled"] as const

export function isTerminalCommissionStatus(status: string): boolean {
  return (TERMINAL_COMMISSION_STATUSES as readonly string[]).includes(status)
}
