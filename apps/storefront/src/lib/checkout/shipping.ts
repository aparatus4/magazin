import "server-only";

import { CART_FIELDS, acceptCart, cartExpectationsForRegion } from "../cart/get-cart";
import { getMedusaClient } from "../medusa/sdk.server";
import { requireCheckoutCart } from "./cart";
import {
  CheckoutError,
  findShippingOption,
  summarizeShippingOptions,
  type ShippingOptionSummary,
} from "./policy";

/**
 * The submitted value is an option id only. The amount is re-read from the
 * fulfilment module for this exact cart, so a tampered form cannot introduce a
 * 0 RON shipping option. Medusa removes any method for the same shipping
 * profile before adding this one, so re-selecting is a replace, not a second
 * charge.
 */
export async function selectCheckoutShippingOption(optionId: string): Promise<void> {
  const { cart } = await requireCheckoutCart();
  const regionId = cart.region_id;
  if (!regionId) throw new CheckoutError("cart_rejected");

  const sdk = getMedusaClient();

  let options: ShippingOptionSummary[];
  try {
    const { shipping_options } = await sdk.store.fulfillment.listCartOptions({
      cart_id: cart.id,
    });
    options = summarizeShippingOptions(shipping_options ?? []);
  } catch {
    console.warn("[checkout] Shipping options could not be loaded.");
    throw new CheckoutError("no_shipping_options");
  }

  const chosen = findShippingOption(options, optionId);
  if (!chosen) throw new CheckoutError("invalid_shipping_option");

  let updated;
  try {
    ({ cart: updated } = await sdk.store.cart.addShippingMethod(
      cart.id,
      { option_id: chosen.id },
      { fields: CART_FIELDS },
    ));
  } catch {
    console.warn("[checkout] Shipping method could not be added.");
    throw new CheckoutError("shipping_failed");
  }

  // Session-aware, like the address step: a bound cart verified against guest
  // expectations fails `customer_mismatch` after the method was already added.
  acceptCart(updated, await cartExpectationsForRegion(regionId));
}
