import { z } from "zod"

import {
  AcceptQuoteSchema,
  CreateQuoteInputSchema,
  CreateUploadIntentSchema,
  FinalizeQuoteUploadSchema,
} from "@forma/contracts/quote"

import { parseBody, parseQuery } from "../commissions/validators"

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
 * The customer's own list (§9.5 item 2148's quote surface).
 *
 * Two integers and nothing else: an owner filter in the query would be a way to
 * ask for somebody else's quotes, and the route derives the owner from the
 * session. `limit` is capped at the page size the storefront renders, `offset`
 * is bounded so an absurd value cannot scan the table.
 */
export const StoreQuoteListQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(20).optional(),
    offset: z.coerce.number().int().min(0).max(10_000).optional(),
  })
  .strict()


/**
 * The intent plus the label the customer's file had. The label is sanitised and
 * stored for display only; it never becomes part of the object key.
 */
export const UploadIntentBodySchema = CreateUploadIntentSchema.extend({
  display_filename: z.string().trim().min(1).max(180),
})

export const FinalizeBodySchema = FinalizeQuoteUploadSchema
export const AcceptBodySchema = AcceptQuoteSchema

/**
 * The checkout body (§9.7 item 2576).
 *
 * Empty is valid — the price comes from the accepted snapshot, and a customer
 * who already saved an address pays with one call. When present, every field is
 * the customer's own data: an email for the receipt, a Romania delivery address,
 * and a shipping-option id that the server checks against the cart's own option
 * list. No amount, currency, customer or cart id is accepted here, so the strict
 * schema refuses them by name.
 */
export const QuoteCheckoutBodySchema = z
  .object({
    email: z.string().trim().email().max(254).optional(),
    shipping_option_id: z.string().trim().min(1).max(64).optional(),
    shipping_address: z
      .object({
        first_name: z.string().trim().min(1).max(120),
        last_name: z.string().trim().min(1).max(120),
        address_1: z.string().trim().min(1).max(240),
        address_2: z.string().trim().max(240).nullish(),
        city: z.string().trim().min(1).max(120),
        postal_code: z.string().trim().min(1).max(24),
        province: z.string().trim().max(120).nullish(),
        country_code: z
          .string()
          .trim()
          .transform((value) => value.toLowerCase())
          .refine((value) => value === "ro", {
            message: "country_code must be ro (Romania-only delivery)",
          }),
        phone: z.string().trim().min(6).max(32).nullish(),
      })
      .strict()
      .optional(),
  })
  .strict()

/** Completion takes no input: an absent body is accepted, any key is a 400. */
export const EmptyBodySchema = z.object({}).strict()

export { parseBody, parseQuery }
