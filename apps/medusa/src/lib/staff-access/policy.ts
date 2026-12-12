import type { StaffRole } from "@forma/contracts/commission"

/**
 * Who may call what, at the route layer (§8.7.3 G12, F-12).
 *
 * `authenticate("user")` only proves identity. This table is the route-level
 * authority check, and the commission module re-checks the same rules per edge
 * in `COMMISSION_TRANSITION_GUARDS` — a route that only authenticates is how an
 * `ops` user reaches a pricing form.
 *
 * `transition` deliberately admits every staff role: the edge decides. Moving
 * `brief_received>review` needs `artist`, pricing and cancelling need `finance`,
 * shipping needs `ops`, and that table is the single source of truth. The route
 * guard still refuses a user with no staff role at all, which is the case a
 * missing guard would let through.
 */
export const STAFF_ROUTE_ROLES = {
  /** List and detail: any staff member may read a commission. */
  read: ["ops", "artist", "finance", "admin"],
  /** Assignment is an ops duty; admin may do everything. */
  assign: ["ops", "admin"],
  transition: ["ops", "artist", "finance", "admin"],
  /** finance alone prices. */
  price: ["finance", "admin"],
  /** artist alone sends proofs. */
  proof: ["artist", "admin"],
  checkout: ["finance", "admin"],
  mismatch: ["finance", "admin"],
  /**
   * Publication is a studio/business act (§11 D-39 decision 7): an artist may
   * preview proofs, but showing work publicly is `ops`/`admin`.
   */
  marketing: ["ops", "admin"],
  /**
   * Quotes (§9.7 item 2577). The edge table in the quotes module is still the
   * deciding authority; these entries are the route-level first gate and name
   * the same roles the guard table names, so the two cannot drift.
   */
  quoteRead: ["ops", "artist", "finance", "admin"],
  quoteAssign: ["ops", "admin"],
  /** Reject and replacement-upload are review edges: `ops|admin`. */
  quoteReview: ["ops", "admin"],
  /** Approve, price and send are money/commitment edges: `finance|admin`. */
  quotePrice: ["finance", "admin"],
  /**
   * Reviews (§9.8 item 6). Reading the moderation queue is an ops view like the
   * commission board, and publishing a customer's words publicly is the same
   * act as publishing a proof: `ops|admin`, never `artist` or `finance`.
   */
  reviewRead: ["ops", "admin"],
  reviewModerate: ["ops", "admin"],
} as const satisfies Record<string, readonly StaffRole[]>

export type StaffRouteAction = keyof typeof STAFF_ROUTE_ROLES

/**
 * True when at least one granted role is allowed.
 *
 * An empty grant never passes, including for an action whose list is empty —
 * `some` over an empty array is already false, and this stays explicit so a
 * future table entry cannot accidentally mean "everyone".
 */
export function hasAnyStaffRole(
  granted: readonly StaffRole[],
  allowed: readonly StaffRole[]
): boolean {
  if (granted.length === 0 || allowed.length === 0) return false
  return granted.some((role) => allowed.includes(role))
}

/**
 * Keep only known roles, deduplicated and in the canonical order.
 *
 * Roles come from the database, not a header, but an unrecognised value must
 * never widen a check: it is dropped rather than passed through.
 */
export function normaliseStaffRoles(
  values: readonly string[] | null | undefined,
  known: readonly StaffRole[]
): StaffRole[] {
  if (!values || values.length === 0) return []
  const present = new Set(values)
  return known.filter((role) => present.has(role))
}

/**
 * Admin request-body ceilings, mirroring the Store family.
 *
 * Also declared as body-parser matchers in `src/api/middlewares.ts`: an anchored,
 * case-sensitive matcher silently hands a trailing-slash or upper-case variant
 * the framework's 100 KB default instead of the cap, so every admin matcher ends
 * `(?:\/+)?$` with the `i` flag.
 */
export const ADMIN_BODY_LIMITS = {
  assign: "4kb",
  transition: "4kb",
  price: "8kb",
  proof: "4kb",
  /**
   * The proof upload is two calls with small JSON bodies — the file itself goes
   * to the signed URL, never through this server (§12 B-1).
   */
  proofUpload: "4kb",
  proofFinalize: "4kb",
  checkout: "4kb",
  mismatch: "4kb",
  marketing: "4kb",
  quoteAssign: "4kb",
  quoteReview: "4kb",
  quotePrice: "8kb",
  quoteReplacement: "4kb",
} as const

export type AdminBodyLimit = keyof typeof ADMIN_BODY_LIMITS
