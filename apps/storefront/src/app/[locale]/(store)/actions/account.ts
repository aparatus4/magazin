"use server";

import { redirect } from "next/navigation";
import { hasLocale } from "next-intl";
import { routing } from "@/i18n/routing";
import { registerCustomer, signInCustomer } from "@/lib/auth/authenticate";
import { clearSessionToken } from "@/lib/auth/cookie";
import { authErrorKey } from "@/lib/auth/policy";
import { MutationRejectedError, mutationErrorKey } from "@/lib/security/policy";
import { guardMutation } from "@/lib/security/request";

/**
 * Every action here is a public POST endpoint. They validate their own form,
 * never trust a customer id from the client, and return a message key instead
 * of provider detail. Medusa answers in the same way for an unknown email and
 * a wrong password, and the UI keeps that ambiguity. `guardMutation` rejects an
 * unverifiable origin and bounds sign-in attempts per identity and address.
 */

export type AccountActionState =
  | { status: "idle" }
  | { status: "error"; key: string };

const resolveLocale = (value: FormDataEntryValue | null) =>
  typeof value === "string" && hasLocale(routing.locales, value) ? value : null;

const readField = (formData: FormData, name: string): string => {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
};

/**
 * Where to land after signing in.
 *
 * Only a path this site owns is accepted: a leading `/`, one of the two locales,
 * and nothing that could become a protocol-relative URL (`//evil.test`) or carry
 * a query. Anything else falls back to the account page, so the form can never
 * be turned into an open redirect.
 */
const NEXT_PATH = /^\/(ro|en)\/[A-Za-z0-9\-/]*$/;

const resolveNext = (value: FormDataEntryValue | null, locale: string): string => {
  if (typeof value !== "string" || !NEXT_PATH.test(value) || value.includes("//")) {
    return `/${locale}/account`;
  }
  return value;
};

export async function signInAction(
  _previousState: AccountActionState,
  formData: FormData,
): Promise<AccountActionState> {
  const locale = resolveLocale(formData.get("locale")) ?? routing.defaultLocale;

  try {
    await guardMutation("account:signin");
  } catch (error) {
    return { status: "error", key: mutationErrorKey(error) ?? "errorGeneric" };
  }

  const result = await signInCustomer({
    email: readField(formData, "email"),
    password: readField(formData, "password"),
  });

  if (!result.ok) {
    return { status: "error", key: authErrorKey(result.code) };
  }

  redirect(resolveNext(formData.get("next"), locale));
}

export async function registerAction(
  _previousState: AccountActionState,
  formData: FormData,
): Promise<AccountActionState> {
  const locale = resolveLocale(formData.get("locale")) ?? routing.defaultLocale;

  try {
    await guardMutation("account:register");
  } catch (error) {
    return { status: "error", key: mutationErrorKey(error) ?? "errorGeneric" };
  }

  const password = readField(formData, "password");
  if (password !== readField(formData, "confirmPassword")) {
    return { status: "error", key: "errorPasswordMismatch" };
  }

  const result = await registerCustomer({
    email: readField(formData, "email"),
    password,
    firstName: readField(formData, "firstName"),
    lastName: readField(formData, "lastName"),
  });

  if (!result.ok) {
    return { status: "error", key: authErrorKey(result.code) };
  }

  redirect(`/${locale}/account`);
}

/**
 * Sign-out is cookie deletion: the JWT is stateless, so there is no server
 * session to revoke (the token simply expires). No state is returned; the form
 * posts without JavaScript.
 */
export async function signOutAction(formData: FormData): Promise<void> {
  const locale = resolveLocale(formData.get("locale")) ?? routing.defaultLocale;

  try {
    await guardMutation("account:signout");
  } catch (error) {
    if (!(error instanceof MutationRejectedError)) throw error;
    // A refused sign-out changes nothing; the account page still shows the
    // session rather than pretending the cookie was cleared.
    redirect(`/${locale}/account`);
  }

  await clearSessionToken();
  redirect(`/${locale}`);
}
