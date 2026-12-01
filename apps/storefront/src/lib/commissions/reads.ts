import "server-only";
import type { CommissionDto, CommissionSummaryDto } from "@forma/contracts/commission";
import { getCustomerSession } from "../auth/session";
import { getCommission, listCommissions } from "./api";

/**
 * The page-facing reads.
 *
 * Three outcomes, not two: a backend that cannot be reached is `unavailable`
 * and renders an honest "we could not load this" band, never an empty list that
 * tells a customer with commissions that they have none.
 */

export const COMMISSION_LIST_LIMIT = 20;

export type MyCommissionList =
  | { status: "ok"; commissions: CommissionSummaryDto[]; total: number }
  | { status: "unavailable" };

export async function listMyCommissions(): Promise<MyCommissionList> {
  const session = await getCustomerSession();
  if (!session) return { status: "unavailable" };

  const result = await listCommissions(session.token, { limit: COMMISSION_LIST_LIMIT });
  if (!result.ok) {
    if (result.failure.status !== 404) {
      console.warn(`[commissions] List failed (${result.failure.status}).`);
    }
    return { status: "unavailable" };
  }

  return {
    status: "ok",
    commissions: result.data.commissions,
    total: result.data.count,
  };
}

export type MyCommission =
  | { status: "found"; commission: CommissionDto }
  | { status: "missing" }
  | { status: "unavailable" };

/**
 * A commission that does not exist and one owned by somebody else answer the
 * same `missing`, because that is what the Store API answers: the page then
 * renders one neutral not-found, so ids cannot be probed through the UI either.
 */
export async function getMyCommission(id: string): Promise<MyCommission> {
  const session = await getCustomerSession();
  if (!session) return { status: "missing" };

  const result = await getCommission(session.token, id);
  if (!result.ok) {
    if (result.failure.status === 404) return { status: "missing" };
    console.warn(`[commissions] Detail read failed (${result.failure.status}).`);
    return { status: "unavailable" };
  }

  return { status: "found", commission: result.data.commission };
}
