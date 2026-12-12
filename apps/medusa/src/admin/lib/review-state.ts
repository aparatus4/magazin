import type { ReviewStatus } from "@forma/contracts/review"

/**
 * Display helpers for the review board (§9.8 item 6).
 *
 * The status tuple is **restated, not imported at runtime**, for the reason the
 * commission and quote boards restate theirs: the admin bundle is a Vite app and
 * `@forma/contracts` ships CommonJS output, so a runtime import of
 * `REVIEW_STATUSES` fails its named-export check and leaves the dashboard blank
 * under `medusa develop` — while the production `admin:build` interops CJS and
 * ships green, so the failure exists only in the mode the board is checked in.
 *
 * Type-only imports are erased and safe, and the colour table is typed
 * `Record<ReviewStatus, …>`, so a status added to the contract fails this file's
 * typecheck instead of silently missing from the filter. `verify-reviews`
 * asserts this table equals the contract's tuple name for name, which is the
 * tripwire that catches the reverse drift.
 */

type BadgeColor = "grey" | "green" | "red" | "orange" | "blue" | "purple"

const STATUS_COLORS: Record<ReviewStatus, BadgeColor> = {
  pending: "orange",
  published: "green",
  rejected: "red",
}

/** The filter vocabulary, in decision order, derived from the colour table. */
export const ADMIN_REVIEW_STATUSES: readonly ReviewStatus[] = Object.keys(
  STATUS_COLORS,
) as ReviewStatus[]

export function reviewStatusColor(status: ReviewStatus): BadgeColor {
  return STATUS_COLORS[status] ?? "grey"
}

export const REVIEW_ACTIONS = ["publish", "reject"] as const
export type ReviewAction = (typeof REVIEW_ACTIONS)[number]

export function reviewActionLabel(action: ReviewAction): string {
  return action === "publish" ? "Publish" : "Reject"
}

/** Stars as a compact glyph string; the board is a table, not a product page. */
export function ratingStars(rating: number): string {
  const filled = Math.max(0, Math.min(5, Math.round(rating)))
  return `${"★".repeat(filled)}${"☆".repeat(5 - filled)}`
}
