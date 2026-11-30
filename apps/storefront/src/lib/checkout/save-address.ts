import "server-only";

import { CART_FIELDS, acceptCart, cartExpectations } from "../cart/get-cart";
import { getMedusaClient } from "../medusa/sdk.server";
import { requireCheckoutCart } from "./cart";
import { CheckoutError, toMedusaAddress, type CheckoutAddress } from "./policy";

/**
 * Saves the contact email and the Romania shipping/billing address on the
 * cookie cart. The address is re-validated by the caller's Zod schema; this
 * function only re-checks cart ownership and verifies Medusa's answer.
 *
 * Medusa recalculates item tax and available shipping options as a result, so
 * the response cart is verified before the page renders it.
 */
export async function saveCheckoutAddress(address: CheckoutAddress): Promise<void> {
  const { cart } = await requireCheckoutCart();
  const regionId = cart.region_id;
  if (!regionId) throw new CheckoutError("cart_rejected");

  const medusaAddress = toMedusaAddress(address);

  const sdk = getMedusaClient();
  let updated;

  try {
    ({ cart: updated } = await sdk.store.cart.update(
      cart.id,
      {
        email: address.email,
        shipping_address: medusaAddress,
        billing_address: medusaAddress,
      },
      { fields: CART_FIELDS },
    ));
  } catch {
    console.warn("[checkout] Address update failed.");
    throw new CheckoutError("cart_changed");
  }

  acceptCart(updated, cartExpectations(regionId));
}
