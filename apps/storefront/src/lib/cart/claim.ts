import "server-only";
import type { HttpTypes } from "@medusajs/types";
import { getMedusaClient } from "../medusa/sdk.server";
import { customerAuthHeaders } from "../auth/session";
import { clearCartId, readCartId } from "./cookie";
import { CART_CUSTOMER_METADATA_KEY } from "./policy";

/**
 * Cart ownership below the cookie.
 *
 * Medusa's Store API does not return a cart's `customer_id`, and it does not
 * reject a customer-token request for someone else's cart, so the cart guard
 * cannot read ownership from the response. Adoption therefore stamps the cart
 * metadata with the customer id after `transferCart`, and the guard compares
 * that marker with the session.
 *
 * The marker is written with the cart id, which is itself the secret: anyone
 * who can rewrite it already controls the basket. It is a defence against a
 * stale or swapped cookie and against serving a guest cart in an authenticated
 * session, not against someone holding the cart id.
 */

export async function stampCartOwner(
  cartId: string,
  token: string,
  customerId: string,
): Promise<HttpTypes.StoreCart> {
  const { cart } = await getMedusaClient().store.cart.update(
    cartId,
    { metadata: { [CART_CUSTOMER_METADATA_KEY]: customerId } },
    {},
    customerAuthHeaders(token),
  );

  return cart;
}

/**
 * Binds a cart to the signed-in customer. Returns the re-read cart, or null when
 * the cart could not be adopted (completed, foreign, expired, or an outage).
 */
export async function claimCart(
  cartId: string,
  token: string,
  customerId: string,
): Promise<HttpTypes.StoreCart | null> {
  try {
    await getMedusaClient().store.cart.transferCart(cartId, {}, customerAuthHeaders(token));
    return await stampCartOwner(cartId, token, customerId);
  } catch (error) {
    console.warn(
      `[cart] Claiming a cart failed (${
        (error as { status?: number } | null)?.status ?? "unknown"
      }).`,
    );
    return null;
  }
}

/**
 * Called from the sign-in and registration actions. The guest basket survives
 * the sign-in; a cart that cannot be claimed is dropped so the next add starts
 * a clean, correctly bound cart.
 */
export async function adoptGuestCart(token: string, customerId: string): Promise<void> {
  const cartId = await readCartId();
  if (!cartId) return;

  const claimed = await claimCart(cartId, token, customerId);
  if (!claimed) await clearCartId();
}
