import { z } from "zod"

import {
  AcceptQuoteSchema,
  CreateQuoteInputSchema,
  CreateUploadIntentSchema,
  FinalizeQuoteUploadSchema,
} from "@forma/contracts/quote"

import { parseBody } from "../commissions/validators"

/**
 * Store-side quote request schemas (§9.7 item 2562).
 *
 * Every schema is strict, so a body that tries to set ownership
 * (`owner_customer_id`, `customer_id`), lifecycle (`status`,
 * `aggregate_version`), money (`unit_minor`, `total_minor`, `pricing`,
 * `pricing_snapshot_sha256`), revision (`spec_revision`) or storage
 * (`staging_key`, `quarantine_key`, `object_key`) is a 400 naming the key —
 * never silently stripped and never trusted.
 *
 * The shared contracts stay the single source of truth for the shapes they own;
 * only the transport-only additions are declared here. `parseBody` is the
 * commission family's helper on purpose: one error text, one status.
 */

/**
 * The request, plus the one browser-supplied field that is not part of it.
 *
 * `turnstile_token` is the challenge answer for a new account (§8.7.3 I). It is
 * a transport concern of this route; the handler strips it before the workflow
 * so nothing downstream can mistake it for quote data.
 */
export const CreateQuoteBodySchema = CreateQuoteInputSchema.extend({
  turnstile_token: z.string().trim().min(1).max(4096).optional(),
})

/**
 * The intent plus the label the customer's file had. The label is sanitised and
 * stored for display only; it never becomes part of the object key.
 */
export const UploadIntentBodySchema = CreateUploadIntentSchema.extend({
  display_filename: z.string().trim().min(1).max(180),
})

export const FinalizeBodySchema = FinalizeQuoteUploadSchema
export const AcceptBodySchema = AcceptQuoteSchema

/** Checkout takes no input: an absent body is accepted, any key is a 400. */
export const EmptyBodySchema = z.object({}).strict()

export { parseBody }
