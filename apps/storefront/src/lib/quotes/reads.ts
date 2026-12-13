import "server-only";
import type { QuoteCapabilities, QuoteDto, QuoteSummaryDto } from "@forma/contracts/quote";
import { getCustomerSession } from "../auth/session";
import { getQuote, getQuoteCapabilities, listQuotes } from "./api";

/**
 * The page-facing reads for the quote surface.
 *
 * Three outcomes, not two: a backend that cannot be reached is `unavailable`
 * and renders an honest "we could not load this" band, never an empty list that
 * tells a customer holding a sent offer that they have none.
 */

export const QUOTE_LIST_LIMIT = 20;

export type MyQuoteList =
  | { status: "ok"; quotes: QuoteSummaryDto[]; total: number }
  | { status: "unavailable" };

export async function listMyQuotes(): Promise<MyQuoteList> {
  const session = await getCustomerSession();
  if (!session) return { status: "unavailable" };

  const result = await listQuotes(session.token, { limit: QUOTE_LIST_LIMIT });
  if (!result.ok) {
    if (result.failure.status !== 404) {
      console.warn(`[quotes] List failed (${result.failure.status}).`);
    }
    return { status: "unavailable" };
  }

  return {
    status: "ok",
    quotes: result.data.quotes,
    total: result.data.count,
  };
}

export type MyQuote =
  | { status: "found"; quote: QuoteDto }
  | { status: "missing" }
  | { status: "unavailable" };

/**
 * A quote that does not exist and one owned by somebody else answer the same
 * `missing`, because that is what the Store API answers: the page renders one
 * neutral not-found, so ids cannot be probed through the UI either.
 */
export async function getMyQuote(id: string): Promise<MyQuote> {
  const session = await getCustomerSession();
  if (!session) return { status: "missing" };

  const result = await getQuote(session.token, id);
  if (!result.ok) {
    if (result.failure.status === 404) return { status: "missing" };
    console.warn(`[quotes] Detail read failed (${result.failure.status}).`);
    return { status: "unavailable" };
  }

  return { status: "found", quote: result.data.quote };
}

export type QuoteCapabilitiesRead =
  | { status: "ok"; capabilities: QuoteCapabilities }
  | { status: "signed_out" }
  | { status: "unavailable" };

/**
 * The menu the start form may offer.
 *
 * `signed_out` is not a failure: the page renders a sign-in invitation, because
 * creating a quote needs the customer the owner is derived from. `unavailable`
 * is a deployment gap (no capabilities document, or Medusa unreachable) and is
 * said plainly rather than replaced by invented options.
 */
export async function getQuoteCapabilitiesForCustomer(): Promise<QuoteCapabilitiesRead> {
  const session = await getCustomerSession();
  if (!session) return { status: "signed_out" };

  const result = await getQuoteCapabilities(session.token);
  if (!result.ok) {
    if (result.failure.status !== 401) {
      console.warn(`[quotes] Capabilities read failed (${result.failure.status}).`);
    }
    return result.failure.status === 401
      ? { status: "signed_out" }
      : { status: "unavailable" };
  }

  return { status: "ok", capabilities: result.data };
}
