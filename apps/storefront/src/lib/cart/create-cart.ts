import "server-only";
import { getMedusaEnv } from "../env";
import { getRomaniaRegion } from "../medusa/queries/catalog";
import { getMedusaClient } from "../medusa/sdk.server";
import { writeCartId } from "./cookie";
import { acceptCart, cartExpectations, CART_FIELDS, getCart, type LoadedCart } from "./get-cart";
import { CartError } from "./policy";

/**
 * Creating a cart stores its id in the cookie, and Next.js only permits cookie
 * writes from a Server Action or Route Handler. Call these from
 * `app/[locale]/(store)/actions/`, never from a Server Component render.
 *
 * A first add from two concurrent tabs can create two carts; the last cookie
 * write wins and the other cart expires on its own. Merging would require the
 * customer-auth flow that lands with the account work.
 */

export async function createCart(): Promise<LoadedCart> {
  const region = await getRomaniaRegion();
  if (!region) throw new CartError("region_unavailable");

  const { salesChannelId } = getMedusaEnv();

  const { cart } = await getMedusaClient().store.cart.create(
    {
      region_id: region.id,
      // The publishable key already scopes the request; sending the configured
      // channel makes the server-side expectation explicit and testable.
      ...(salesChannelId ? { sales_channel_id: salesChannelId } : {}),
    },
    { fields: CART_FIELDS },
  );

  const loaded = acceptCart(cart, cartExpectations(region.id));
  await writeCartId(loaded.cart.id);

  return loaded;
}

/** Current cookie cart, or a fresh Romania cart when none exists or it expired. */
export async function ensureCart(): Promise<LoadedCart> {
  return (await getCart()) ?? createCart();
}
