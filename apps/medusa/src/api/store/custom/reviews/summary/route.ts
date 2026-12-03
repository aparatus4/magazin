import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { emptyRatingSummary } from "@forma/contracts/review"

import { resolveReviews } from "../../../../../lib/reviews/container"
import { sendReviewError } from "../../../../../lib/reviews/http"
import { parseQuery } from "../../commissions/validators"
import { RatingSummaryQuerySchema } from "../validators"

/**
 * GET /store/custom/reviews/summary — published ratings, aggregated.
 *
 * Two shapes, decided by the query, so a caller never pays for a read it does not
 * use:
 *
 * - `?product_ids=a,b` answers `{ products: { a: summary, b: summary } }` for a
 *   listing page or a product page;
 * - no parameter answers `{ overall: summary }` for the `/reviews` header.
 *
 * An empty set is `{ average: null, count: 0 }` — never `0` stars, which is what
 * a page would render as "rated zero" instead of "not rated yet". Products with
 * no published reviews are present in the map with that empty summary, so the
 * client does not have to distinguish "absent" from "none".
 */
export async function GET(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const query = parseQuery(RatingSummaryQuerySchema, req.query)
    const reviews = resolveReviews(req.scope)

    if (query.product_ids.length === 0) {
      res.json({
        overall: await reviews.ratingSummaryOverall(),
        products: {},
      })
      return
    }

    const summaries = await reviews.ratingSummariesForProducts(query.product_ids)
    const products: Record<string, ReturnType<typeof emptyRatingSummary>> = {}
    for (const id of query.product_ids) products[id] = summaries[id] ?? emptyRatingSummary()

    res.json({ overall: null, products })
  } catch (error) {
    sendReviewError(res, error)
  }
}
