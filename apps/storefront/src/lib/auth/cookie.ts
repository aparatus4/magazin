import "server-only";
import { cookies } from "next/headers";
import { AUTH_COOKIE_NAME, authCookieOptions, isSessionToken } from "./policy";

/**
 * The Medusa customer JWT is an opaque bearer value: whoever holds it acts as
 * that customer. It lives only in an HttpOnly cookie, so page scripts and any
 * future XSS payload cannot read or exfiltrate it.
 *
 * Writes are only legal from a Server Action or a Route Handler (Next.js cannot
 * set cookies while an RSC streams), so `writeSessionToken`/`clearSessionToken`
 * must never be called from a render path.
 */

export async function readSessionToken(): Promise<string | null> {
  const store = await cookies();
  const value = store.get(AUTH_COOKIE_NAME)?.value.trim() ?? "";

  return isSessionToken(value) ? value : null;
}

export async function writeSessionToken(token: string): Promise<void> {
  if (!isSessionToken(token)) {
    // A malformed token would make every later read fail closed; refuse it here.
    throw new Error("Refusing to store a malformed Medusa customer token.");
  }

  const store = await cookies();
  store.set(
    AUTH_COOKIE_NAME,
    token,
    authCookieOptions(process.env.NODE_ENV === "production"),
  );
}

/**
 * Clearing the cookie is the sign-out. Medusa's customer auth is JWT-based and
 * has no server-side session to revoke, so the token stays valid until it
 * expires (24 hours); it is simply no longer reachable from the browser.
 */
export async function clearSessionToken(): Promise<void> {
  const store = await cookies();
  store.delete(AUTH_COOKIE_NAME);
}
