import "server-only";

import type { HttpTypes } from "@medusajs/types";
import { getCart } from "../cart/get-cart";
import type { CartSummary } from "../cart/policy";
import { getMedusaClient } from "../medusa/sdk.server";
import {
  checkoutReadiness,
  summarizeCardProviders,
  summarizeShippingOptions,
  type CheckoutReadiness,
  type ShippingOptionSummary,
} from "./policy";

/**
 * Checkout reads are request-scoped: the cart lives in an HttpOnly cookie and
 * every figure is Medusa's. Nothing here is wrapped in `use cache`, matching
 * the `no-store` rule for cart, customer, and pricing data in PLAN §6.1.
 */

export interface CheckoutAddressView {
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  address1: string;
  address2: string | null;
  city: string;
  province: string | null;
  postalCode: string;
}

export interface CheckoutView {
  summary: CartSummary;
  address: CheckoutAddressView | null;
  shippingOptions: ShippingOptionSummary[];
  selectedShippingOptionId: string | null;
  cardProviders: { id: string }[];
  readiness: CheckoutReadiness;
}

const readAddress = (
  address: HttpTypes.StoreCartAddress | undefined,
  email: string | null,
): CheckoutAddressView | null => {
  if (!address) return null;
  if (!address.first_name || !address.last_name || !address.address_1 || !address.city) {
    return null;
  }
  if (!address.postal_code) return null;

  return {
    firstName: address.first_name,
    lastName: address.last_name,
    email: email ?? "",
    phone: address.phone ?? null,
    address1: address.address_1,
    address2: address.address_2 ?? null,
    city: address.city,
    province: address.province ?? null,
    postalCode: address.postal_code,
  };
};

/**
 * Fulfilment options depend on the shipping address and the cart's stock
 * locations, so they are only requested once an address exists. A provider
 * outage must not break the page: the customer sees no options and can retry.
 */
async function loadShippingOptions(cartId: string): Promise<ShippingOptionSummary[]> {
  try {
    const { shipping_options } = await getMedusaClient().store.fulfillment.listCartOptions({
      cart_id: cartId,
    });
    return summarizeShippingOptions(shipping_options ?? []);
  } catch {
    console.warn("[checkout] Shipping options could not be loaded.");
    return [];
  }
}

async function loadCardProviders(regionId: string): Promise<{ id: string }[]> {
  try {
    const { payment_providers } = await getMedusaClient().store.payment.listPaymentProviders({
      region_id: regionId,
    });
    return summarizeCardProviders(payment_providers ?? []);
  } catch {
    console.warn("[checkout] Payment providers could not be loaded.");
    return [];
  }
}

export async function getCheckoutView(): Promise<CheckoutView | null> {
  const loaded = await getCart();
  if (!loaded) return null;

  const { cart, summary } = loaded;
  const regionId = cart.region_id;
  if (!regionId) return null;

  const email = cart.email ?? null;
  const address = readAddress(cart.shipping_address, email);
  const hasItems = summary.lines.length > 0;

  const shippingOptions =
    hasItems && address ? await loadShippingOptions(cart.id) : [];
  const cardProviders = hasItems ? await loadCardProviders(regionId) : [];

  const shippingMethodCount = cart.shipping_methods?.length ?? 0;

  return {
    summary,
    address,
    shippingOptions,
    selectedShippingOptionId: cart.shipping_methods?.[0]?.shipping_option_id ?? null,
    cardProviders,
    readiness: checkoutReadiness({
      itemCount: summary.itemCount,
      email,
      hasShippingAddress: address !== null,
      shippingMethodCount,
      cardProviderCount: cardProviders.length,
    }),
  };
}
