/**
 * Account session contract shared by the server-only auth layer and its tests.
 *
 * Pure by design: no `server-only`, no `next/headers`, no `process.env`. The
 * cookie store lives in `cookie.ts`, the Medusa calls in `session.ts` and
 * `authenticate.ts`, and the order reads in `../account/orders.ts`.
 *
 * The session is a Medusa customer JWT. It is a bearer credential: whoever
 * holds it can act as that customer, so it lives only in an HttpOnly cookie and
 * is never echoed into a DTO, a URL, or client JavaScript.
 */

import { z } from "zod";

export const AUTH_COOKIE_NAME = "forma_auth";

/**
 * Medusa issues a customer JWT with a 24-hour lifetime by default. The cookie
 * mirrors that ceiling; an expired token fails closed (the session reads null
 * and the account routes redirect to sign-in).
 */
export const AUTH_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24;

const MAX_SESSION_TOKEN_LENGTH = 4096;

/** Three base64url segments. Covers every Medusa JWT without parsing it. */
const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/;

export function isSessionToken(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= MAX_SESSION_TOKEN_LENGTH &&
    SESSION_TOKEN_PATTERN.test(value)
  );
}

export function authCookieOptions(isProduction: boolean) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isProduction,
    path: "/",
    maxAge: AUTH_COOKIE_MAX_AGE_SECONDS,
  };
}

/** Medusa customer ids, as returned by the Store API. */
const CUSTOMER_ID_PATTERN = /^cus_[0-9A-Za-z]{6,64}$/;

export const isCustomerId = (value: unknown): value is string =>
  typeof value === "string" && CUSTOMER_ID_PATTERN.test(value);

/** Store API order ids. Also rejects a tampered `/account/orders/...` path. */
const ORDER_ID_PATTERN = /^order_[0-9A-Za-z]{6,64}$/;

export const isAccountOrderId = (value: unknown): value is string =>
  typeof value === "string" && ORDER_ID_PATTERN.test(value);

/** One page of order history is a short list, not an export. */
export const ORDER_HISTORY_LIMIT = 20;

const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_LENGTH = 128;

const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email());

/**
 * Registration enforces a minimum length before Medusa sees the password. The
 * password is never trimmed: spaces are legitimate characters, and the value is
 * never logged or echoed back.
 */
const passwordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH)
  .max(PASSWORD_MAX_LENGTH)
  .refine((value) => value.trim().length > 0);

export const LoginSchema = z.strictObject({
  email: emailSchema,
  // A login must accept whatever the customer registered with; only the
  // request bound is enforced here, so a legacy short password still works.
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});

export const RegisterSchema = z
  .strictObject({
    email: emailSchema,
    password: passwordSchema,
    firstName: z.string().trim().max(80).optional().default(""),
    lastName: z.string().trim().max(80).optional().default(""),
  })
  .transform((value) => ({
    ...value,
    firstName: value.firstName || null,
    lastName: value.lastName || null,
  }));

export type LoginInput = z.infer<typeof LoginSchema>;
export type RegisterInput = z.infer<typeof RegisterSchema>;

export type AuthErrorCode =
  | "invalid_credentials"
  | "email_in_use"
  | "invalid_input"
  | "unavailable"
  | "generic";

/** Message keys only: a rejected sign-in never reveals whether the email exists. */
export function authErrorKey(code: AuthErrorCode): string {
  switch (code) {
    case "invalid_credentials":
      return "errorInvalidCredentials";
    case "email_in_use":
      return "errorEmailInUse";
    case "invalid_input":
      return "errorInvalidInput";
    case "unavailable":
      return "errorUnavailable";
    default:
      return "errorGeneric";
  }
}

export type OrderStatusTone = "neutral" | "progress" | "done" | "attention";

/** Order, payment, and fulfillment states are display-only; Medusa stays authoritative. */
export function orderStatusKey(status: string | null | undefined): string {
  switch (status) {
    case "pending":
      return "statusPending";
    case "completed":
      return "statusCompleted";
    case "canceled":
      return "statusCanceled";
    case "requires_action":
      return "statusRequiresAction";
    default:
      return "statusUnknown";
  }
}

export function paymentStatusKey(status: string | null | undefined): string {
  switch (status) {
    case "not_paid":
      return "paymentNotPaid";
    case "awaiting":
      return "paymentAwaiting";
    case "authorized":
    case "partially_authorized":
      return "paymentAuthorized";
    case "captured":
    case "partially_captured":
      return "paymentCaptured";
    case "partially_refunded":
    case "refunded":
      return "paymentRefunded";
    case "canceled":
      return "paymentCanceled";
    case "failed":
    case "requires_action":
      return "paymentFailed";
    default:
      return "paymentUnknown";
  }
}

export function fulfillmentStatusKey(status: string | null | undefined): string {
  switch (status) {
    case "not_fulfilled":
      return "fulfillmentNotFulfilled";
    case "partially_fulfilled":
    case "partially_shipped":
    case "partially_delivered":
      return "fulfillmentInProgress";
    case "fulfilled":
    case "shipped":
    case "delivered":
      return "fulfillmentDone";
    case "canceled":
      return "fulfillmentCanceled";
    default:
      return "fulfillmentUnknown";
  }
}

export function orderStatusTone(status: string | null | undefined): OrderStatusTone {
  switch (status) {
    case "completed":
      return "done";
    case "pending":
      return "progress";
    case "canceled":
    case "requires_action":
      return "attention";
    default:
      return "neutral";
  }
}
