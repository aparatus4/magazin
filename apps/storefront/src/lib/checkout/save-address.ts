import "server-only";

import { CART_FIELDS, acceptCart, cartExpectationsForRegion } from "../cart/get-cart";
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
 *
 * `analyticsId` — the visitor's anonymous funnel id, when they consented — is
 * written to the cart's metadata, which Medusa copies onto the order at
 * completion. That is how the server-side `purchase` event, emitted long after
 * this request, can still be attributed to the same visitor (§9.5).
 */
export async function saveCheckoutAddress(
  address: CheckoutAddress,
  options: { analyticsId?: string | null } = {},
): Promise<void> {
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
        // Merged, never replaced: a promotion or a future integration may
        // already have written something here.
        ...(options.analyticsId
          ? { metadata: { ...(cart.metadata ?? {}), analytics_id: options.analyticsId } }
          : {}),
      },
      { fields: CART_FIELDS },
    ));
  } catch {
    console.warn("[checkout] Address update failed.");
    throw new CheckoutError("cart_changed");
  }

  // The session-aware expectations: a signed-in customer's cart is bound to
  // them (`claimCart` stamps the owner at sign-in), so guest expectations would
  // reject it with `customer_mismatch` *after* Medusa had already saved the
  // address.
  acceptCart(updated, await cartExpectationsForRegion(regionId));
}
