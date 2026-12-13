import { z } from "zod"

import {
  QUOTE_STATUSES,
  QuotePriceSnapshotSchema,
} from "@forma/contracts/quote"

/**
 * Admin-side request schemas (§9.7 item 2577).
 *
 * Everything is `.strict()`, so a body that tries to set `status` on a route
 * that does not take one, a price digest, an owner id or an object key is a 400
 * naming the key rather than a silently-stripped field. Staff send optimistic
 * tokens (`expected_aggregate_version`) on purpose: the server still owns the
 * actor, the price arithmetic and the lifecycle, and a stale token answers
 * `STALE_STATE` instead of overwriting a newer decision.
 *
 * Two audiences, two fields, on every action that can be explained: `message`
 * is customer-visible, `private_note` is staff-only. One `reason` field that
 * meant "private" on one route and "public" on another is how an internal
 * remark ends up in front of a customer.
 */

const STATUS_VALUES = QUOTE_STATUSES

export const AdminQuoteListQuerySchema = z
  .object({
    status: z.enum(STATUS_VALUES).optional(),
    assigned_staff_user_id: z.string().trim().min(1).max(128).optional(),
    owner_customer_id: z.string().trim().min(1).max(128).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
    offset: z.coerce.number().int().min(0).optional(),
  })
  .strict()

export const AdminAssignBodySchema = z
  .object({
    /** `null` clears the assignment. */
    assigned_staff_user_id: z.string().trim().min(1).max(128).nullable(),
    expected_aggregate_version: z.number().int().positive(),
    private_note: z.string().trim().max(500).nullish(),
  })
  .strict()

/**
 * Approve or reject a reviewed quote.
 *
 * The body names the *observed* status as well as the version: a staff member
 * who opened the detail page while the quote was `processing` must not reject a
 * quote that has since moved, and the two-token CAS makes that a coded conflict.
 */
export const AdminReviewBodySchema = z
  .object({
    expected_status: z.enum(["review_required"]),
    expected_aggregate_version: z.number().int().positive(),
    /** Required on a rejection: the customer is told why. */
    message: z.string().trim().max(500).nullish(),
    private_note: z.string().trim().max(500).nullish(),
  })
  .strict()

export const AdminSendBodySchema = z
  .object({
    expected_status: z.enum(["estimated"]),
    expected_aggregate_version: z.number().int().positive(),
    message: z.string().trim().max(500).nullish(),
    private_note: z.string().trim().max(500).nullish(),
  })
  .strict()

export const AdminPriceBodySchema = z
  .object({
    expected_aggregate_version: z.number().int().positive(),
    /** The exact server-side snapshot the customer will be allowed to accept. */
    snapshot: QuotePriceSnapshotSchema,
    expires_at: z.string().datetime(),
    message: z.string().trim().max(500).nullish(),
    private_note: z.string().trim().max(500).nullish(),
  })
  .strict()

export const AdminReplacementBodySchema = z
  .object({
    expected_aggregate_version: z.number().int().positive(),
    /** Customer-visible instruction; the studio still needs a file. */
    message: z.string().trim().max(500).nullish(),
    private_note: z.string().trim().max(500).nullish(),
  })
  .strict()

export { parseBody, parseQuery } from "../commissions/validators"
