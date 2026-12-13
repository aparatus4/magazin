import type { CommissionStatus } from "@forma/contracts/commission"

/**
 * The state machine as the board knows it.
 *
 * Why a mirror and not the contract import: `packages/contracts` compiles to
 * CommonJS, and the Admin dashboard is served by Vite. In production the bundler
 * interops it; in `medusa develop` the workspace package is served as a source
 * module, so `require("zod")` is undefined and a named import fails at load time
 * with `does not provide an export named 'COMMISSION_STATUSES'`. Importing the
 * contract here would break the board in development — the mode it is checked in.
 *
 * The duplication is guarded instead of trusted: `verify:staff-access` imports
 * this file and asserts both tables are equal to `COMMISSION_STATUSES` and
 * `COMMISSION_TRANSITIONS`. A drift fails the verifier, and the server remains
 * authoritative either way — an edge the board offered that the service refuses
 * comes back as a coded error, never as a state change.
 */

export const ADMIN_STATUSES = [
  "brief_received",
  "review",
  "quote_sent",
  "deposit_pending",
  "sculpting",
  "proof_sent",
  "changes_requested",
  "approved",
  "printing",
  "finishing",
  "balance_pending",
  "shipped",
  "cancelled",
] as const satisfies readonly CommissionStatus[]

export const ADMIN_TRANSITIONS: Record<CommissionStatus, readonly CommissionStatus[]> = {
  brief_received: ["review", "cancelled"],
  review: ["quote_sent", "cancelled"],
  quote_sent: ["deposit_pending", "review", "cancelled"],
  deposit_pending: ["sculpting", "cancelled"],
  sculpting: ["proof_sent", "cancelled"],
  proof_sent: ["changes_requested", "approved", "cancelled"],
  changes_requested: ["sculpting", "cancelled"],
  approved: ["printing", "cancelled"],
  printing: ["finishing", "cancelled"],
  finishing: ["balance_pending", "shipped", "cancelled"],
  balance_pending: ["shipped", "cancelled"],
  shipped: [],
  cancelled: [],
}
