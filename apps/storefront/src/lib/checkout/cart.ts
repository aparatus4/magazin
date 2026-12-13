import "server-only";

import { readCartId } from "../cart/cookie";
import { loadCart, type LoadedCart } from "../cart/get-cart";
import { CheckoutError } from "./policy";

/**
 * The single entry point every checkout mutation uses. It re-reads the cart
 * from the HttpOnly cookie and re-verifies it, so a submitted form can never
 * mutate a cart id the caller supplied, a foreign cart, or an empty basket.
 */
export async function requireCheckoutCart(): Promise<LoadedCart> {
  const cartId = await readCartId();
  if (!cartId) throw new CheckoutError("missing_cart");

  const loaded = await loadCart(cartId);
  if (!loaded) throw new CheckoutError("missing_cart");
  if (loaded.summary.lines.length === 0) throw new CheckoutError("empty_cart");

  return loaded;
}
