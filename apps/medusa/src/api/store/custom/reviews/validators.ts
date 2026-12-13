import { z } from "zod"

/**
 * Query schemas for the review routes (§9.8 item 6).
 *
 * Strict, like every other list query here: a caller that invents a parameter is
 * a caller with a wrong idea about the route, and silently ignoring `status` on a
 * public list would let someone believe they filtered something. The public list
 * has no status parameter at all — published is the only thing it can return.
 */

const productId = z.string().regex(/^[A-Za-z0-9_]{1,128}$/, "must be an id")

export const PublicReviewListQuerySchema = z
  .object({
    product_id: productId.optional(),
    limit: z.coerce.number().int().min(1).max(50).optional(),
    offset: z.coerce.number().int().min(0).optional(),
  })
  .strict()

/**
 * A comma-separated product id set for the summary route.
 *
 * Bounded at 24 because the storefront asks per page (a listing shows a handful
 * of products) and an unbounded set is a scan. Duplicates are dropped by the
 * service, and an empty string means "no products", not "every product".
 */
export const RatingSummaryQuerySchema = z
  .object({
    // Absent means "the whole site" — `/reviews` asks for the overall header and
    // a product page asks for its own id. A required parameter here would make
    // the overall read answer 400 and silently fall back to an empty summary.
    product_ids: z
      .string()
      .trim()
      .max(2048)
      .optional()
      .transform((value) =>
        value ? value.split(",").map((id) => id.trim()).filter(Boolean) : [],
      )
      .refine((ids) => ids.length <= 24, "at most 24 product ids")
      .refine((ids) => ids.every((id) => productId.safeParse(id).success), "must be ids"),
  })
  .strict()

export const AdminReviewListQuerySchema = z
  .object({
    status: z.enum(["pending", "published", "rejected"]).optional(),
    limit: z.coerce.number().int().min(1).max(50).optional(),
    offset: z.coerce.number().int().min(0).optional(),
  })
  .strict()
