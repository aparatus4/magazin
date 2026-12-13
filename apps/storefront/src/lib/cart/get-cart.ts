import "server-only";
import type { HttpTypes } from "@medusajs/types";
import { getMedusaEnv } from "../env";
import { getRomaniaRegion } from "../medusa/queries/catalog";
import { getMedusaClient } from "../medusa/sdk.server";
import { getCustomerSession } from "../auth/session";
import { readCartId } from "./cookie";
import {
  CartError,
  summarizeCart,
  verifyCart,
  type CartExpectations,
  type CartSummary,
} from "./policy";

/**
 * Cart reads are never cached: the cart id is request-scoped and every price,
 * total, and inventory decision must come from Medusa on this request. The
 * `use cache` catalogue layer in `../medusa/queries` is the opposite policy on
 * purpose, so the two must not be mixed.
 */

/**
 * Narrow field list. `*items.total` and friends are computed by Medusa's cart
 * totals step; without them the guard cannot cross-check the stored cart total
 * against its own lines.
 */
export const CART_FIELDS = [
  "id",
  "region_id",
  "customer_id",
  "sales_channel_id",
  "currency_code",
  "completed_at",
  "metadata",
  "email",
  "item_total",
  "item_subtotal",
  "item_tax_total",
  "total",
  "subtotal",
  "tax_total",
  "discount_total",
  "shipping_total",
  "shipping_subtotal",
  "*items",
  "*items.variant",
  "*items.total",
  "*items.subtotal",
  "*items.item_total",
  "*items.item_subtotal",
  // Checkout needs the saved address and the chosen method; neither is used by
  // the cart guard, and both are request-scoped with the rest of the cart.
  "*shipping_address",
  "*shipping_methods",
].join(",");

export interface LoadedCart {
  cart: HttpTypes.StoreCart;
  summary: CartSummary;
}

/**
 * What every read and mutation must agree on. Sales channel is enforced only
 * when configured: the publishable key already scopes Store API carts to the
 * storefront channel, and `MEDUSA_SALES_CHANNEL_ID` makes that explicit.
 *
 * Customer binding is resolved from the session: a guest cart must have no
 * customer, and a signed-in customer's cart must belong to exactly that
 * customer id. A guest cart read after sign-in is rejected, which is why the
 * sign-in action adopts the cart before the session cookie is written.
 */
export function cartExpectations(
  regionId: string,
  customerId: string | null,
): CartExpectations {
  // `customerId` is deliberately required, with no guest default: every caller
  // must state who it believes is acting. The checkout address and shipping
  // steps once omitted it and silently expected a guest cart, which rejected
  // every signed-in customer's bound cart after the mutation had already
  // applied.
  return { regionId, salesChannelId: getMedusaEnv().salesChannelId, customerId };
}

/** Region + the current session's customer, for the read, create, and mutate paths. */
export async function cartExpectationsForRegion(
  regionId: string,
): Promise<CartExpectations> {
  const session = await getCustomerSession();
  return cartExpectations(regionId, session?.customer.id ?? null);
}

/**
 * Runs the guard on a cart Medusa just returned. Throws instead of returning a
 * half-valid cart, so a caller can never persist an id or a mutation result
 * that failed verification.
 */
export function acceptCart(
  cart: HttpTypes.StoreCart,
  expectations: CartExpectations,
): LoadedCart {
  const violations = verifyCart(cart, expectations);

  if (violations.length > 0) {
    console.warn(`[cart] Rejected a cart (${violations.join(", ")}).`);
    throw new CartError("cart_rejected");
  }

  const summary = summarizeCart(cart);

  if (!summary) {
    console.warn("[cart] Rejected a cart whose totals could not be read.");
    throw new CartError("cart_rejected");
  }

  return { cart, summary };
}

/**
 * Loads and verifies a specific cart id. Returns null for an unknown, deleted,
 * or malformed cart so callers clear the dangling cookie instead of crashing.
 */
export async function loadCart(cartId: string): Promise<LoadedCart | null> {
  const region = await getRomaniaRegion();
  if (!region) return null;

  const expectations = await cartExpectationsForRegion(region.id);

  let cart: HttpTypes.StoreCart;
  try {
    ({ cart } = await getMedusaClient().store.cart.retrieve(cartId, {
      fields: CART_FIELDS,
    }));
  } catch {
    // Medusa answers 404 for an expired or foreign cart id. That is a normal
    // outcome of a stale cookie, not an error worth logging with request data.
    return null;
  }

  const violations = verifyCart(cart, expectations);
  if (violations.length > 0) {
    console.warn(`[cart] Rejected a cart (${violations.join(", ")}).`);
    return null;
  }

  return acceptCart(cart, expectations);
}

/** Server Component / Server Action read of the current cookie cart. */
export async function getCart(): Promise<LoadedCart | null> {
  const cartId = await readCartId();
  if (!cartId) return null;

  try {
    return await loadCart(cartId);
  } catch {
    // A missing backend configuration is a deployment problem; the page renders
    // its empty state rather than failing the whole route.
    return null;
  }
}
