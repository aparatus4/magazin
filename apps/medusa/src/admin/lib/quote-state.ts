import type { QuoteStatus } from "@forma/contracts/quote"
import type { StaffRole } from "@forma/contracts/commission"

import type { QuoteAssetState } from "./types"

/**
 * Display helpers for the quote board (§9.7 item 2577).
 *
 * The status tuple is restated, not imported at runtime. The admin bundle is a
 * Vite app and `@forma/contracts` ships CommonJS output, so a runtime import of
 * `QUOTE_STATUSES` fails its named-export check and leaves the dashboard blank
 * in development. The commission board restates its statuses for the same
 * reason. The colour table below is typed `Record<QuoteStatus, …>`, so a status
 * added to the contract fails this file's typecheck, and the filter list is
 * derived from that table rather than maintained beside it.
 */

type BadgeColor = "grey" | "green" | "red" | "orange" | "blue" | "purple"

const STATUS_COLORS: Record<QuoteStatus, BadgeColor> = {
  draft: "grey",
  upload_pending: "grey",
  quarantined: "blue",
  processing: "blue",
  review_required: "orange",
  estimated: "purple",
  sent: "purple",
  accepted: "green",
  converted: "green",
  expired: "grey",
  cancelled: "red",
  rejected: "red",
}

/** The filter vocabulary, in lifecycle order, derived from the colour table. */
export const ADMIN_QUOTE_STATUSES: readonly QuoteStatus[] = Object.keys(
  STATUS_COLORS,
) as QuoteStatus[]

export function quoteStatusColor(status: QuoteStatus): BadgeColor {
  return STATUS_COLORS[status] ?? "grey"
}

const ASSET_COLORS: Record<QuoteAssetState, BadgeColor> = {
  intent: "grey",
  uploaded: "blue",
  quarantined: "blue",
  processing: "blue",
  retryable_error: "orange",
  accepted: "green",
  rejected: "red",
  deleted: "grey",
  expired: "grey",
  abandoned: "grey",
}

export function quoteAssetColor(state: QuoteAssetState): BadgeColor {
  return ASSET_COLORS[state] ?? "grey"
}

/**
 * Which quote controls a viewer may see. Display only: the server's role
 * matchers and the module's edge guards decide. A drift shows a button that
 * answers `403 FORBIDDEN_ROLE`, never the reverse.
 */
export type QuoteAction =
  | "assign"
  | "approve"
  | "reject"
  | "price"
  | "send"
  | "replacement"

export const QUOTE_ACTION_ROLES: Record<QuoteAction, readonly StaffRole[]> = {
  assign: ["ops", "admin"],
  approve: ["finance", "admin"],
  reject: ["ops", "admin"],
  price: ["finance", "admin"],
  send: ["finance", "admin"],
  replacement: ["ops", "admin"],
}

export function canQuoteAct(
  roles: readonly StaffRole[],
  action: QuoteAction,
): boolean {
  return roles.some((role) => QUOTE_ACTION_ROLES[action].includes(role))
}
