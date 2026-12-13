import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { resolveCommissions } from "../../../../lib/commissions/container"
import { toAdminCommissionSummary } from "../../../../lib/commissions/admin-dto"
import { sendCommissionError } from "../../../../lib/commissions/http"
import {
  requireStaffActor,
  type StaffRequest,
} from "../../../../lib/staff-access/require-role"
import { AdminListQuerySchema, parseQuery } from "./validators"

/**
 * GET /admin/custom/commissions — the staff work queue.
 *
 * Bounded (limit ≤ 100) and filterable by the columns an operator triages on:
 * status, assignee and due date. Every row is a summary; the detail route owns
 * the assets, events and charges.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    requireStaffActor(req as StaffRequest)
    const query = parseQuery(AdminListQuerySchema, req.query)

    const service = resolveCommissions(req.scope)
    const { commissions, count } = await service.listCommissionsForStaff({
      status: query.status,
      assigned_user_id: query.assigned_user_id,
      due_before: query.due_before ? new Date(query.due_before) : undefined,
      limit: query.limit,
      offset: query.offset,
    })

    res.json({
      commissions: commissions.map(toAdminCommissionSummary),
      count,
      limit: query.limit ?? 20,
      offset: query.offset ?? 0,
    })
  } catch (error) {
    sendCommissionError(res, error)
  }
}
