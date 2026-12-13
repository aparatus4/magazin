import type { CommissionStatus } from "@forma/contracts/commission"

/**
 * Display formatting for the board.
 *
 * Money is formatted from integer minor units in the commission's own currency —
 * never from a float, and never converted. The storefront shows an indicative EUR
 * figure; the admin shows what was actually charged, in RON (D-1: display-only
 * EUR never reaches a payment path).
 */

const MONEY_LOCALE = "ro-RO"
/** The dashboard UI is English; ro-RO only where the currency convention needs it. */
const DATE_LOCALE = "en-GB"

export function formatMoney(minor: number | null | undefined, currency: string | null): string {
  if (minor === null || minor === undefined || !Number.isInteger(minor)) return "—"
  const code = (currency ?? "ron").toUpperCase()
  try {
    return new Intl.NumberFormat(MONEY_LOCALE, {
      style: "currency",
      currency: code,
      minimumFractionDigits: 2,
    }).format(minor / 100)
  } catch {
    return `${(minor / 100).toFixed(2)} ${code}`
  }
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return "—"
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return "—"
  return new Intl.DateTimeFormat(DATE_LOCALE, { dateStyle: "medium" }).format(date)
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return "—"
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return "—"
  return new Intl.DateTimeFormat(DATE_LOCALE, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date)
}

/** `proof_sent` → `Proof sent`. Status keys are wire values, never sentences. */
export function humanize(value: string): string {
  const spaced = value.replace(/_/g, " ")
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return "—"
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
}

type BadgeColor = "grey" | "green" | "red" | "orange" | "blue" | "purple"

const STATUS_COLORS: Record<CommissionStatus, BadgeColor> = {
  brief_received: "grey",
  review: "blue",
  quote_sent: "purple",
  deposit_pending: "orange",
  sculpting: "blue",
  proof_sent: "orange",
  changes_requested: "orange",
  approved: "green",
  printing: "purple",
  finishing: "purple",
  balance_pending: "orange",
  shipped: "green",
  cancelled: "red",
}

export function statusColor(status: CommissionStatus): BadgeColor {
  return STATUS_COLORS[status] ?? "grey"
}

const CHARGE_COLORS: Record<string, BadgeColor> = {
  requires_payment: "orange",
  processing: "blue",
  authorized: "blue",
  captured: "green",
  partially_refunded: "purple",
  refunded: "grey",
  canceled: "grey",
  expired: "grey",
  mismatch: "red",
  mismatch_resolved: "grey",
}

export function chargeColor(status: string): BadgeColor {
  return CHARGE_COLORS[status] ?? "grey"
}

const ASSET_COLORS: Record<string, BadgeColor> = {
  intent: "grey",
  uploaded: "blue",
  quarantined: "blue",
  processing: "blue",
  available: "green",
  rejected: "red",
  deleted: "grey",
  expired: "grey",
}

export function assetColor(state: string): BadgeColor {
  return ASSET_COLORS[state] ?? "grey"
}

/** Minor units → the plain "1234.56" form the price inputs accept. */
export function minorToRonInput(minor: number | null | undefined): string {
  if (minor === null || minor === undefined || !Number.isInteger(minor)) return ""
  return (minor / 100).toFixed(2)
}

/**
 * Parse a RON amount typed by staff into integer minor units.
 *
 * Accepts `4500`, `4500.5`, `4 500,50` and `4.500,50`: the ro-RO form uses the
 * dot for thousands and the comma for decimals, which is the opposite of the
 * English form, and guessing wrong by a factor of 100 in a price field is not an
 * acceptable failure mode. Returns `null` when the value is not a valid amount,
 * and the caller refuses to submit rather than rounding silently.
 */
export function parseRonToMinor(input: string): number | null {
  const trimmed = input.trim()
  if (trimmed.length === 0) return null

  const hasComma = trimmed.includes(",")
  const normalised = hasComma
    ? trimmed.replace(/\./g, "").replace(",", ".")
    : trimmed.replace(/\s/g, "")

  if (!/^\d+(\.\d{1,2})?$/.test(normalised)) return null
  const minor = Math.round(Number(normalised) * 100)
  return Number.isFinite(minor) && minor > 0 ? minor : null
}
