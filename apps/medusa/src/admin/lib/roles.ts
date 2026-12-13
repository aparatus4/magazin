import type { CommissionStatus, StaffRole } from "@forma/contracts/commission"

/**
 * Which buttons the board may show, per role.
 *
 * This is a **display** table, not an authorization one. The server decides:
 * `requireRole` in `src/api/middlewares.ts` gates the route, and the module's
 * `COMMISSION_TRANSITION_GUARDS` gates the edge. A drift between this file and
 * those makes the board offer an action that comes back `403 FORBIDDEN_ROLE` —
 * visible and harmless — never the other way round.
 *
 * Note the asymmetry the plan records (§8.7.3 G3): pricing and cancellation are
 * finance, proof and printing edges are artist, shipping is ops, assignment is
 * ops, and admin may do everything.
 */

export type AdminAction = "assign" | "price" | "proof" | "checkout" | "mismatch" | "marketing"

export const ACTION_ROLES: Record<AdminAction, readonly StaffRole[]> = {
  assign: ["ops", "admin"],
  price: ["finance", "admin"],
  proof: ["artist", "admin"],
  checkout: ["finance", "admin"],
  mismatch: ["finance", "admin"],
  // Mirrors `MARKETING_ROLES` in lib/staff-access/policy.ts (D-39).
  marketing: ["ops", "admin"],
}

export function canAct(roles: readonly StaffRole[], action: AdminAction): boolean {
  return roles.some((role) => ACTION_ROLES[action].includes(role))
}

/**
 * Staff-driven edges, mirroring `COMMISSION_TRANSITION_GUARDS`.
 *
 * Two edges are deliberately absent because they are not staff decisions:
 * `proof_sent>approved` and `proof_sent>changes_requested` belong to the owning
 * customer. `sculpting>proof_sent` is also absent from the generic control: it
 * needs a specific proof asset and a revision bump, so it is its own action.
 *
 * Every `*>cancelled` edge is listed as finance but is refused server-side while
 * `CANCELLATION_POLICY_APPROVED` is false (D-5 still open), so the board renders
 * it disabled with that reason rather than letting staff click into a refusal.
 */
export const STAFF_EDGE_ROLES: Record<string, readonly StaffRole[]> = {
  "brief_received>review": ["artist", "admin"],
  "review>quote_sent": ["finance", "admin"],
  "quote_sent>review": ["finance", "admin"],
  "quote_sent>deposit_pending": ["finance", "admin"],
  "deposit_pending>sculpting": ["finance", "admin"],
  "changes_requested>sculpting": ["artist", "admin"],
  "approved>printing": ["artist", "admin"],
  "printing>finishing": ["artist", "admin"],
  "finishing>balance_pending": ["finance", "admin"],
  "finishing>shipped": ["ops", "admin"],
  "balance_pending>shipped": ["ops", "admin"],
}

/** Preconditions worth explaining in the UI, from the same guard table. */
export const STAFF_EDGE_PRECONDITIONS: Record<string, string> = {
  "deposit_pending>sculpting": "needs a captured deposit",
  "changes_requested>sculpting": "needs a captured deposit",
  "approved>printing": "needs a captured deposit",
  "printing>finishing": "needs a captured deposit",
  "finishing>balance_pending": "needs a captured deposit",
  "finishing>shipped": "needs every charge settled",
  "balance_pending>shipped": "needs every charge settled",
}

/**
 * D-5 cancellation/refund policy is approved (PLAN.md §11, 2026-12-02):
 * finance|admin, any stage before shipment, never an automatic refund. The
 * board enables the edge for those roles and still requires a reason — the
 * workflow refuses a cancellation without one.
 */
export const CANCELLATION_POLICY_APPROVED = true

/** Roles the server accepts for every `>cancelled` edge (D-5). */
export const CANCELLATION_ROLES: readonly StaffRole[] = ["finance", "admin"]

export type StaffEdge = {
  edge: string
  to: CommissionStatus
  allowed: boolean
  reason: string | null
}

/**
 * The edges the current viewer may attempt from `status`.
 *
 * `allowed: false` entries are still rendered — with their reason — because a
 * disabled control that explains itself is better than a control that vanishes
 * and leaves staff guessing whether the plan has a gap.
 */
export function staffEdgesFrom(
  status: CommissionStatus,
  roles: readonly StaffRole[],
  transitions: Record<CommissionStatus, readonly CommissionStatus[]>
): StaffEdge[] {
  return transitions[status].flatMap((to): StaffEdge[] => {
    const edge = `${status}>${to}`

    if (to === "cancelled") {
      const allowed =
        CANCELLATION_POLICY_APPROVED &&
        CANCELLATION_ROLES.some((role) => roles.includes(role))
      return [
        {
          edge,
          to,
          allowed,
          reason: allowed
            ? "Requires a reason; voids open charges, never refunds automatically"
            : CANCELLATION_POLICY_APPROVED
              ? "Finance or admin only (D-5)"
              : "Refused while the cancellation policy is undecided (D-5)",
        },
      ]
    }

    // Handled by the proof card, which names the asset and bumps the revision.
    if (edge === "sculpting>proof_sent") return []

    const allowedRoles = STAFF_EDGE_ROLES[edge]
    if (!allowedRoles) return []

    const pre = STAFF_EDGE_PRECONDITIONS[edge]
    return [
      {
        edge,
        to,
        allowed: allowedRoles.some((role) => roles.includes(role)),
        reason: pre ? `Requires ${pre}` : null,
      },
    ]
  })
}
