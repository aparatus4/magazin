import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { resolveQuotes } from "../../../../lib/quotes/container"
import { toAdminQuoteSummaryDto } from "../../../../lib/quotes/admin-dto"
import { sendQuoteError } from "../../../../lib/quotes/http"
import {
  requireStaffActor,
  type StaffRequest,
} from "../../../../lib/staff-access/require-role"
import { AdminQuoteListQuerySchema, parseQuery } from "./validators"

/**
 * GET /admin/custom/quotes — the staff quote queue (§9.7 item 2577).
 *
 * Bounded (limit ≤ 100) and filterable by the three columns an operator
 * triages on: status, assignee and the owning customer. Every row is a summary;
 * the detail route owns the assets, analysis, events and links. The count is
 * the filtered total, so the pagination control reflects the query rather than
 * the page.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    requireStaffActor(req as StaffRequest)
    const query = parseQuery(AdminQuoteListQuerySchema, req.query)

    const service = resolveQuotes(req.scope)
    const { quotes, count } = await service.listQuotesForStaff({
      status: query.status,
      assigned_staff_user_id: query.assigned_staff_user_id,
      owner_customer_id: query.owner_customer_id,
      limit: query.limit,
      offset: query.offset,
    })

    res.json({
      quotes: quotes.map(toAdminQuoteSummaryDto),
      count,
      limit: query.limit ?? 20,
      offset: query.offset ?? 0,
    })
  } catch (error) {
    sendQuoteError(res, error)
  }
}
