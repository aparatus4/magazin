import "server-only";

import { clearCartId, readCartId } from "../cart/cookie";
import { loadCart } from "../cart/get-cart";
import { getMedusaClient } from "../medusa/sdk.server";
import { requireCheckoutCart } from "./cart";
import { readOrderId, writeOrderId } from "./order-cookie";
import {
  CheckoutError,
  findPaymentClientSecret,
  summarizeCardProviders,
} from "./policy";

/**
 * Stripe payments are orchestrated by Medusa: the storefront creates or reuses
 * a Payment Collection and asks the Stripe provider for a session, then mounts
 * Elements against the client secret the provider returned. No PaymentIntent,
 * amount, or capture flag is ever computed in the browser.
 */

export interface CardPaymentSession {
  providerId: string;
  clientSecret: string;
}

/**
 * Re-validates address, email, and delivery on the freshly loaded cart before
 * any Payment Session exists. This is the server-side gate for the "no session
 * without a complete checkout" rule; the page's readiness DTO is display-only.
 */
export async function startCardPayment(providerId: string): Promise<CardPaymentSession> {
  const { cart } = await requireCheckoutCart();

  if (!cart.email || !cart.shipping_address) {
    throw new CheckoutError("payment_unavailable");
  }
  if ((cart.shipping_methods?.length ?? 0) !== 1) {
    throw new CheckoutError("payment_unavailable");
  }

  const regionId = cart.region_id;
  if (!regionId) throw new CheckoutError("cart_rejected");

  const sdk = getMedusaClient();

  let allowed: { id: string }[];
  try {
    const { payment_providers } = await sdk.store.payment.listPaymentProviders({
      region_id: regionId,
    });
    allowed = summarizeCardProviders(payment_providers ?? []);
  } catch {
    console.warn("[checkout] Payment providers could not be loaded.");
    throw new CheckoutError("payment_unavailable");
  }

  if (!allowed.some((provider) => provider.id === providerId)) {
    throw new CheckoutError("payment_unavailable");
  }

  try {
    const { payment_collection } = await sdk.store.payment.initiatePaymentSession(cart, {
      provider_id: providerId,
    });
    const clientSecret = findPaymentClientSecret(
      payment_collection.payment_sessions ?? [],
      providerId,
    );

    if (!clientSecret) throw new CheckoutError("payment_unavailable");

    return { providerId, clientSecret };
  } catch (error) {
    if (error instanceof CheckoutError) throw error;
    console.warn("[checkout] Payment session creation failed.");
    throw new CheckoutError("payment_failed");
  }
}

/**
 * Completes the Stripe-authorized cart through Medusa, then clears the cart
 * cookie and records the order id for the confirmation page.
 *
 * Idempotent by cart state: a browser refresh after order placement finds no
 * cart cookie (or a completed cart) and returns the already-recorded order id
 * instead of creating a second order. `cart.complete` itself is the idempotent
 * Medusa workflow.
 */
export async function completeCheckout(): Promise<string | null> {
  const cartId = await readCartId();
  if (!cartId) return readOrderId();

  const loaded = await loadCart(cartId);
  if (!loaded) return readOrderId();
  if (loaded.cart.completed_at) return readOrderId();

  let result;
  try {
    result = await getMedusaClient().store.cart.complete(loaded.cart.id);
  } catch {
    console.warn("[checkout] Cart completion failed.");
    throw new CheckoutError("order_failed");
  }

  if (result.type !== "order") {
    // Medusa returns the cart plus a reason (e.g. the payment was not
    // authorized). The reason is provider detail and stays out of the UI.
    console.warn("[checkout] Cart completion was rejected.");
    throw new CheckoutError("payment_failed");
  }

  await clearCartId();
  await writeOrderId(result.order.id);

  return result.order.id;
}
