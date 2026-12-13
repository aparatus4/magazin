import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AUTH_COOKIE_MAX_AGE_SECONDS,
  AUTH_COOKIE_NAME,
  LoginSchema,
  RegisterSchema,
  authCookieOptions,
  authErrorKey,
  fulfillmentStatusKey,
  isAccountOrderId,
  isCustomerId,
  isSessionToken,
  orderStatusKey,
  orderStatusTone,
  paymentStatusKey,
} from "../src/lib/auth/policy.ts";

// A structurally valid JWT (three base64url segments); the signature is not
// verified here on purpose, the Store API is the authority on the token.
const TOKEN = `eyJhbGciOiJIUzI1NiJ9.${"a".repeat(64)}.${"b".repeat(43)}`;

// --- session token -------------------------------------------------------

test("session token accepts a Medusa-shaped JWT", () => {
  assert.equal(isSessionToken(TOKEN), true);
});

test("malformed session tokens are rejected before they reach a cookie", () => {
  for (const value of [
    "",
    "not-a-token",
    "only.two",
    `a.b.${"c".repeat(5000)}`,
    `${TOKEN} `,
    null,
    undefined,
    42,
  ]) {
    assert.equal(isSessionToken(value), false, `accepted ${String(value).slice(0, 20)}`);
  }
});

test("the auth cookie is HttpOnly, SameSite=Lax, and Secure only in production", () => {
  const production = authCookieOptions(true);
  const development = authCookieOptions(false);

  assert.equal(AUTH_COOKIE_NAME, "forma_auth");
  assert.equal(production.httpOnly, true);
  assert.equal(production.sameSite, "lax");
  assert.equal(production.secure, true);
  assert.equal(production.path, "/");
  assert.equal(production.maxAge, AUTH_COOKIE_MAX_AGE_SECONDS);

  // Local http development must still be able to set the cookie.
  assert.equal(development.secure, false);
  assert.equal(development.httpOnly, true);
});

test("customer and order id guards reject other prefixes", () => {
  assert.equal(isCustomerId("cus_01M8R4RKAE5HQ7187J5VXA9GJD"), true);
  assert.equal(isCustomerId("cart_01M8R4RKAE5HQ7187J5VXA9GJD"), false);

  assert.equal(isAccountOrderId("order_01M8R4V2R2BGCSVJN5KJRDEK8R"), true);
  assert.equal(isAccountOrderId("order_"), false);
  assert.equal(isAccountOrderId("ord_01M8R4V2R2BGCSVJN5KJRDEK8R"), false);
  assert.equal(isAccountOrderId("order_01M8R4V2R2BGCSVJN5KJRD/../../etc"), false);
});

// --- credential parsing --------------------------------------------------

test("login normalises the email and keeps the password verbatim", () => {
  const parsed = LoginSchema.safeParse({
    email: "  Buyer@Example.COM ",
    password: " spaces matter ",
  });

  assert.equal(parsed.success, true);
  assert.equal(parsed.data.email, "buyer@example.com");
  assert.equal(parsed.data.password, " spaces matter ");
});

test("login rejects missing fields and unknown keys", () => {
  assert.equal(LoginSchema.safeParse({ email: "a@b.co" }).success, false);
  assert.equal(
    LoginSchema.safeParse({ email: "a@b.co", password: "x", isAdmin: true }).success,
    false,
  );
  assert.equal(LoginSchema.safeParse({ email: "not-an-email", password: "x" }).success, false);
});

test("registration enforces a minimum password length and trims names", () => {
  const short = RegisterSchema.safeParse({ email: "a@b.co", password: "short" });
  assert.equal(short.success, false);

  const parsed = RegisterSchema.safeParse({
    email: "New@Example.com",
    password: "long-enough",
    firstName: "  Ana ",
    lastName: "   ",
  });

  assert.equal(parsed.success, true);
  assert.equal(parsed.data.email, "new@example.com");
  assert.equal(parsed.data.firstName, "Ana");
  assert.equal(parsed.data.lastName, null);
});

test("error codes map to message keys and never carry provider detail", () => {
  assert.equal(authErrorKey("invalid_credentials"), "errorInvalidCredentials");
  assert.equal(authErrorKey("email_in_use"), "errorEmailInUse");
  assert.equal(authErrorKey("unavailable"), "errorUnavailable");
  assert.equal(authErrorKey("invalid_input"), "errorInvalidInput");
  assert.equal(authErrorKey("generic"), "errorGeneric");
});

// --- order display mapping ----------------------------------------------

test("order, payment, and fulfillment states map to stable keys", () => {
  assert.equal(orderStatusKey("pending"), "statusPending");
  assert.equal(orderStatusKey("completed"), "statusCompleted");
  assert.equal(orderStatusKey("something_new"), "statusUnknown");
  assert.equal(orderStatusKey(null), "statusUnknown");

  assert.equal(paymentStatusKey("authorized"), "paymentAuthorized");
  assert.equal(paymentStatusKey("captured"), "paymentCaptured");
  assert.equal(paymentStatusKey("refunded"), "paymentRefunded");
  assert.equal(paymentStatusKey("nonsense"), "paymentUnknown");

  assert.equal(fulfillmentStatusKey("not_fulfilled"), "fulfillmentNotFulfilled");
  assert.equal(fulfillmentStatusKey("shipped"), "fulfillmentDone");
  assert.equal(fulfillmentStatusKey("canceled"), "fulfillmentCanceled");
  assert.equal(fulfillmentStatusKey(undefined), "fulfillmentUnknown");
});

test("status tone separates a normal order from one needing attention", () => {
  assert.equal(orderStatusTone("pending"), "progress");
  assert.equal(orderStatusTone("completed"), "done");
  assert.equal(orderStatusTone("canceled"), "attention");
  assert.equal(orderStatusTone("requires_action"), "attention");
  assert.equal(orderStatusTone("archived"), "neutral");
});
