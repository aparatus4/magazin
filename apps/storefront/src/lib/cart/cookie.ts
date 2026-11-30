import "server-only";
import { cookies } from "next/headers";
import { CART_COOKIE_NAME, cartCookieOptions, isCartId } from "./policy";

/**
 * The Medusa cart id is an opaque bearer value: whoever holds it can read that
 * cart. It lives only in an HttpOnly cookie so page scripts and any future XSS
 * payload cannot read or swap it, and it is never echoed into a DTO.
 *
 * Writes are only legal from a Server Action or a Route Handler (Next.js cannot
 * set cookies while an RSC streams), so `writeCartId`/`clearCartId` must never
 * be called from a render path — `create-cart.ts` documents the same rule.
 */

export async function readCartId(): Promise<string | null> {
  const store = await cookies();
  const value = store.get(CART_COOKIE_NAME)?.value.trim() ?? "";

  return isCartId(value) ? value : null;
}

export async function writeCartId(cartId: string): Promise<void> {
  if (!isCartId(cartId)) {
    // A malformed id would make every later read fail closed; refuse it here.
    throw new Error("Refusing to store a malformed Medusa cart id in the cart cookie.");
  }

  const store = await cookies();
  store.set(
    CART_COOKIE_NAME,
    cartId,
    cartCookieOptions(process.env.NODE_ENV === "production"),
  );
}

export async function clearCartId(): Promise<void> {
  const store = await cookies();
  store.delete(CART_COOKIE_NAME);
}
