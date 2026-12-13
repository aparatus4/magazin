import { MedusaError } from "@medusajs/framework/utils"
import { z } from "zod"

import {
  ApproveProofSchema,
  CreateCommissionInputSchema,
  CreateCommissionUploadIntentSchema,
  FinalizeUploadInputSchema,
  RequestProofChangesSchema,
} from "@forma/contracts/commission"

/**
 * Store-side request schemas.
 *
 * Every schema is strict, so a body that tries to set ownership (`customer_id`,
 * `owner_customer_id`), lifecycle (`status`, `aggregate_version` where the
 * contract does not carry it as an optimistic token), money (`price`,
 * `deposit_minor`, `balance_minor`, `amount_minor`), storage (`object_key`,
 * `staging_key`) or payment fields is a 400 naming the key — never silently
 * stripped and never trusted.
 *
 * The shared contracts stay the single source of truth for the shapes they own;
 * only the store-only additions are declared here.
 */

/**
 * The brief, plus the one browser-supplied field that is not part of the brief.
 *
 * `turnstile_token` is the challenge answer for a new account (§8.7.3 I). It is
 * declared here rather than in the shared contract because it is a transport
 * concern of this route; the handler strips it before the workflow so nothing
 * downstream can mistake it for commission data.
 */
export const CreateCommissionBodySchema = CreateCommissionInputSchema.extend({
  turnstile_token: z.string().trim().min(1).max(4096).optional(),
})

/**
 * CreateCommissionUploadIntentSchema plus the source-photo consent block the
 * customer must have accepted. Server-recorded consent is the only proof the
 * customer agreed, so it travels beside the intent rather than inside it.
 */
export const UploadIntentBodySchema = z
  .object({
    ...CreateCommissionUploadIntentSchema.shape,
    source_photo_consent: z
      .object({
        consent_version: z.string().trim().min(1).max(32),
      })
      .strict()
      .optional(),
    /**
     * The separate, optional permission to keep the photographs past retention
     * and use them in the studio's portfolio and marketing (D-35). It is a
     * deliberately distinct field: an implementation that treated it as part of
     * the likeness consent would be collecting marketing permission by
     * implication, which is exactly what the plan forbids.
     */
    marketing_consent: z
      .object({
        consent_version: z.string().trim().min(1).max(32),
      })
      .strict()
      .optional(),
  })
  .strict()

export const FinalizeUploadBodySchema = FinalizeUploadInputSchema
export const ApproveProofBodySchema = ApproveProofSchema
export const RequestProofChangesBodySchema = RequestProofChangesSchema

/**
 * Checkout routes take no input: an absent body is accepted, any supplied key
 * (an amount, a currency, a customer id) is a 400 naming it.
 */
export const EmptyBodySchema = z.object({}).strict()

/**
 * The account list takes paging only. Status filtering belongs to the staff
 * queue; a customer reads their own history newest-first.
 */
export const StoreListQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(50).optional(),
    offset: z.coerce.number().int().min(0).optional(),
  })
  .strict()

function describeIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.join(".")
      return path ? `${path}: ${issue.message}` : issue.message
    })
    .join("; ")
}

/**
 * Validate inside the handler, not through `validateAndTransformBody`: that
 * helper validates with `@medusajs/deps`' own zod, which is not this repo's.
 * A failure is INVALID_DATA (400) naming the failing paths.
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
