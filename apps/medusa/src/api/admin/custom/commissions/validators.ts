import { MedusaError } from "@medusajs/framework/utils"
import { z } from "zod"

import {
  CommissionStatusSchema,
  FinalizeUploadInputSchema,
  MAX_SOURCE_BYTE_SIZE,
  SetCommissionPriceSchema,
  UploadContentTypeSchema,
} from "@forma/contracts/commission"

/**
 * Admin-side request schemas.
 *
 * Staff send optimistic tokens (`expected_aggregate_version`) on purpose: the
 * server still owns the actor, the price arithmetic and the lifecycle, and a
 * stale token is answered `STALE_STATE` instead of overwriting a newer decision.
 * Everything is `.strict()`, so a body that tries to set `owner_customer_id`,
 * `status` (on a route that does not take one), a snapshot hash, or an object
 * key is a 400 naming the key rather than a silently-stripped field.
 */

export const AdminTransitionBodySchema = z
  .object({
    expected_status: CommissionStatusSchema,
    expected_aggregate_version: z.number().int().positive(),
    to_status: CommissionStatusSchema,
    /**
     * Two audiences, two fields. `customer_message` lands on the customer
     * timeline; `private_note` is staff-only. A single `reason` field that meant
     * "private" on one route and "public" on another is how an internal remark
     * ends up in front of a customer.
     */
    customer_message: z.string().trim().max(500).nullish(),
    private_note: z.string().trim().max(500).nullish(),
    /** Required by the proof edges; ignored elsewhere. */
    proof_revision: z.number().int().positive().nullish(),
  })
  .strict()

export const AdminPriceBodySchema = SetCommissionPriceSchema

export const AdminProofBodySchema = z
  .object({
    // Only `sculpting` exits directly to `proof_sent`: after changes are
    // requested the state machine goes `changes_requested>sculpting` first, so
    // accepting that status here would only ever reach `UNGUARDED_TRANSITION`.
    expected_status: z.enum(["sculpting"]),
    expected_aggregate_version: z.number().int().positive(),
    asset_id: z.string().trim().min(1).max(128),
  })
  .strict()

export const AdminAssignBodySchema = z
  .object({
    /** `null` clears the assignment. */
    assigned_user_id: z.string().trim().min(1).max(128).nullable(),
    expected_aggregate_version: z.number().int().positive(),
    /** Staff-only note on the assignment event; same name as the transition route. */
    private_note: z.string().trim().max(500).nullish(),
  })
  .strict()

export const AdminMismatchBodySchema = z
  .object({
    note: z.string().trim().max(500).nullish(),
  })
  .strict()

/** A checkout body carries nothing: the amount comes from the stored split. */
export const EmptyBodySchema = z.object({}).strict()

/**
 * The optional attribution on a publication (§9.6 item 2355, D-39 decision 10).
 *
 * The customer's own words, or absent for anonymous. It is bounded here so the
 * service's backstop never has to be the first thing that refuses it; an empty
 * string means anonymous, not an empty display name.
 */
export const AdminMarketingBodySchema = z
  .object({
    display_name: z.string().trim().max(60).nullish(),
  })
  .strict()

const STATUS_VALUES = CommissionStatusSchema.options

export const AdminListQuerySchema = z
  .object({
    status: z.enum(STATUS_VALUES).optional(),
    assigned_user_id: z.string().trim().min(1).max(128).optional(),
    due_before: z.string().datetime().optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
    offset: z.coerce.number().int().min(0).optional(),
  })
  .strict()

/**
 * The staff proof upload (§12 B-1).
 *
 * There is deliberately no `role` field: this route mints a `proof` intent and
 * nothing else, and `.strict()` turns an attempt to name a role into a 400 that
 * says which key. `content_type` is the shared raster enum and the size the
 * source-photo ceiling, because the same worker decodes a proof (§8.7.2 F-17).
 */
export const AdminProofUploadIntentBodySchema = z
  .object({
    content_type: UploadContentTypeSchema,
    display_filename: z.string().trim().min(1).max(180),
    claimed_byte_size: z.number().int().positive().max(MAX_SOURCE_BYTE_SIZE),
  })
  .strict()

/** The claim is the browser's; the workflow measures the stored object. */
export const AdminFinalizeUploadBodySchema = FinalizeUploadInputSchema

function describeIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.join(".")
      return path ? `${path}: ${issue.message}` : issue.message
    })
    .join("; ")
}

/**
 * Validate inside the handler. `validateAndTransformBody` validates with
 * `@medusajs/deps`' own zod, which is a different major from this repo's, so the
 * contract schemas do not compose with it.
 */
export function parseBody<T extends z.ZodType>(schema: T, body: unknown): z.output<T> {
  const parsed = schema.safeParse(body === undefined || body === null ? {} : body)
  if (parsed.success) return parsed.data
  throw new MedusaError(
    MedusaError.Types.INVALID_DATA,
    `Invalid request body: ${describeIssues(parsed.error)}`
  )
}

export function parseQuery<T extends z.ZodType>(schema: T, query: unknown): z.output<T> {
  const parsed = schema.safeParse(query === undefined || query === null ? {} : query)
  if (parsed.success) return parsed.data
  throw new MedusaError(
    MedusaError.Types.INVALID_DATA,
    `Invalid query: ${describeIssues(parsed.error)}`
  )
}
