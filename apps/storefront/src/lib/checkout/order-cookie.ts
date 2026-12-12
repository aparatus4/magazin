import "server-only";
import { cookies } from "next/headers";

/**
 * The order id after a successful checkout. It is only used to render the
 * confirmation page, so it is short-lived, HttpOnly, and contains nothing but
 * a Medusa order id — never a payment secret.
 */
const ORDER_COOKIE_NAME = "forma_order";
const ORDER_COOKIE_MAX_AGE_SECONDS = 60 * 60;
const ORDER_ID_PATTERN = /^order_[0-9A-Za-z]{6,64}$/;

export const isOrderId = (value: unknown): value is string =>
  typeof value === "string" && ORDER_ID_PATTERN.test(value);

export async function writeOrderId(orderId: string): Promise<void> {
  if (!isOrderId(orderId)) {
    throw new Error("Refusing to store a malformed order id.");
  }

  const store = await cookies();
  store.set(ORDER_COOKIE_NAME, orderId, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: ORDER_COOKIE_MAX_AGE_SECONDS,
  });
}

export async function readOrderId(): Promise<string | null> {
  const store = await cookies();
  const value = store.get(ORDER_COOKIE_NAME)?.value.trim() ?? "";
  return isOrderId(value) ? value : null;
}

export async function clearOrderId(): Promise<void> {
  const store = await cookies();
  store.delete(ORDER_COOKIE_NAME);
}
