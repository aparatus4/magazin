import "server-only";
import { getMedusaClient } from "../medusa/sdk.server";
import { adoptGuestCart } from "../cart/claim";
import { writeSessionToken } from "./cookie";
import {
  LoginSchema,
  RegisterSchema,
  type AuthErrorCode,
  type LoginInput,
  type RegisterInput,
} from "./policy";
import { customerAuthHeaders, getCustomerForToken } from "./session";

/**
 * Sign-in, registration, and guest-cart adoption.
 *
 * Every function here writes a cookie, so it may only be called from a Server
 * Action or Route Handler. Errors are reduced to a code: the caller returns a
 * message key, and no Medusa message, email, or token reaches the browser.
 */

export type AuthResult = { ok: true } | { ok: false; code: AuthErrorCode };

function statusOf(error: unknown): number | null {
  const status = (error as { status?: number } | null)?.status;
  return typeof status === "number" ? status : null;
}

async function signInWithPassword(email: string, password: string): Promise<AuthResult & { token?: string }> {
  try {
    const result = await getMedusaClient().auth.login("customer", "emailpass", {
      email,
      password,
    });

    // Only the emailpass JWT is supported today; a redirect or MFA response
    // means the actor is configured for something this form cannot complete.
    if (typeof result !== "string") {
      return { ok: false, code: "unavailable" };
    }

    return { ok: true, token: result };
  } catch (error) {
    const status = statusOf(error);
    if (status === 400 || status === 401) {
      // Same answer for a wrong password and an unknown address.
      return { ok: false, code: "invalid_credentials" };
    }

    console.warn(`[auth] Sign-in failed (${status ?? "unknown"}).`);
    return { ok: false, code: "unavailable" };
  }
}

export async function signInCustomer(input: LoginInput): Promise<AuthResult> {
  const parsed = LoginSchema.safeParse(input);
  if (!parsed.success) return { ok: false, code: "invalid_input" };

  const result = await signInWithPassword(parsed.data.email, parsed.data.password);
  if (!result.ok || !result.token) return { ok: false, code: result.ok ? "generic" : result.code };

  const customer = await getCustomerForToken(result.token);
  if (!customer) return { ok: false, code: "generic" };

  await adoptGuestCart(result.token, customer.id);
  await writeSessionToken(result.token);

  return { ok: true };
}

export async function registerCustomer(input: RegisterInput): Promise<AuthResult> {
  const parsed = RegisterSchema.safeParse(input);
  if (!parsed.success) return { ok: false, code: "invalid_input" };

  const { email, password, firstName, lastName } = parsed.data;

  let registrationToken: string;
  try {
    const result = await getMedusaClient().auth.register("customer", "emailpass", {
      email,
      password,
    });

    if (typeof result !== "string") {
      return { ok: false, code: "unavailable" };
    }

    registrationToken = result;
  } catch (error) {
    const status = statusOf(error);
    // Medusa answers 401 for an identity that already exists (and 409/422 on
    // some builds). Anything else is an outage, not a bad email.
    if (status === 401 || status === 409 || status === 422) {
      return { ok: false, code: "email_in_use" };
    }

    console.warn(`[auth] Registration failed (${status ?? "unknown"}).`);
    return { ok: false, code: "unavailable" };
  }

  try {
    await getMedusaClient().store.customer.create(
      {
        email,
        ...(firstName ? { first_name: firstName } : {}),
        ...(lastName ? { last_name: lastName } : {}),
      },
      {},
      customerAuthHeaders(registrationToken),
    );
  } catch (error) {
    // The auth identity now exists but has no customer record. The customer can
    // still sign in, and `/store/customers/me` will fail closed until it is
    // repaired, so this is reported as a generic failure rather than a success.
    console.warn(`[auth] Customer profile creation failed (${statusOf(error) ?? "unknown"}).`);
    return { ok: false, code: "generic" };
  }

  // The registration token is actor-less. Signing in again returns a token with
  // the customer attached, which is the only token the Store API accepts.
  const login = await signInWithPassword(email, password);
  if (!login.ok || !login.token) {
    return { ok: false, code: login.ok ? "generic" : login.code };
  }

  const customer = await getCustomerForToken(login.token);
  if (!customer) return { ok: false, code: "generic" };

  await adoptGuestCart(login.token, customer.id);
  await writeSessionToken(login.token);

  return { ok: true };
}
