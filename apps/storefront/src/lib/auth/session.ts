import "server-only";
import { cache } from "react";
import { getMedusaClient } from "../medusa/sdk.server";
import { readSessionToken } from "./cookie";

/**
 * The authenticated customer for this request, resolved from the HttpOnly
 * session cookie. Request-scoped and never cached across requests: customer
 * reads are the `no-store` side of the D-17 policy.
 *
 * `cache()` memoises the lookup within one request, so a page and the cart
 * guard share a single `/store/customers/me` call instead of one each.
 */

export interface SessionCustomer {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
}

export interface CustomerSession {
  token: string;
  customer: SessionCustomer;
}

export const CUSTOMER_FIELDS = "id,email,first_name,last_name,phone";

/** Store API auth header for a customer JWT. Never log the token. */
export function customerAuthHeaders(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

/**
 * An expired, revoked, or tampered token resolves to null: the account routes
 * redirect to sign-in and the cart guard treats the visitor as a guest. The
 * error is not surfaced to the page, and the log line carries no token.
 */
export const getCustomerSession = cache(async (): Promise<CustomerSession | null> => {
  const token = await readSessionToken();
  if (!token) return null;

  const customer = await getCustomerForToken(token);
  return customer ? { token, customer } : null;
});

/**
 * Resolves a JWT to its customer without a cookie read, for the sign-in and
 * registration actions, which hold a fresh token before writing the cookie.
 */
export async function getCustomerForToken(token: string): Promise<SessionCustomer | null> {
  try {
    const { customer } = await getMedusaClient().store.customer.retrieve(
      { fields: CUSTOMER_FIELDS },
      customerAuthHeaders(token),
    );

    if (!customer?.id || !customer.email) return null;

    return {
      id: customer.id,
      email: customer.email,
      firstName: customer.first_name ?? null,
      lastName: customer.last_name ?? null,
      phone: customer.phone ?? null,
    };
  } catch (error) {
    const status = (error as { status?: number } | null)?.status ?? "unknown";
    // 401 is the normal outcome of an expired session, not an incident.
    if (status !== 401) {
      console.warn(`[auth] Customer session lookup failed (${status}).`);
    }
    return null;
  }
}

export async function getCurrentCustomer(): Promise<SessionCustomer | null> {
  return (await getCustomerSession())?.customer ?? null;
}
