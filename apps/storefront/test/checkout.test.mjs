import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import {
  CHECKOUT_COUNTRY_CODE,
  CheckoutAddressSchema,
  checkoutErrorKey,
  checkoutReadiness,
  findPaymentClientSecret,
  findShippingOption,
  isPaymentClientSecret,
  isPaymentProviderId,
  isShippingOptionId,
  normalizeRoPhone,
  summarizeCardProviders,
  summarizeShippingOptions,
  toMedusaAddress,
} from "../src/lib/checkout/policy.ts";

const address = (overrides = {}) => ({
  firstName: "Ana",
  lastName: "Popescu",
  email: "Ana.Popescu@Example.com",
  phone: "+40 721 123 456",
  address1: "Str. Franceză 12",
  address2: "",
  city: "București",
  province: "",
  postalCode: "030101",
  countryCode: "ro",
  ...overrides,
});

/* Phone ------------------------------------------------------------------ */

test("normalizeRoPhone accepts Romanian formats and returns E.164", () => {
  assert.equal(normalizeRoPhone("+40721123456"), "+40721123456");
  assert.equal(normalizeRoPhone("+40 721 123 456"), "+40721123456");
  assert.equal(normalizeRoPhone("0040 721.123.456"), "+40721123456");
  assert.equal(normalizeRoPhone("0721 123 456"), "+40721123456");
  assert.equal(normalizeRoPhone("40721123456"), "+40721123456");
  assert.equal(normalizeRoPhone("721123456"), "+40721123456");
  assert.equal(normalizeRoPhone("021 234 56 78"), "+40212345678");
});

test("normalizeRoPhone rejects non-Romanian or malformed numbers", () => {
  assert.equal(normalizeRoPhone(""), null);
  assert.equal(normalizeRoPhone("12345"), null);
  assert.equal(normalizeRoPhone("+33 6 12 34 56 78"), null);
  assert.equal(normalizeRoPhone("0600000000"), null);
  assert.equal(normalizeRoPhone("+4072112345"), null);
  assert.equal(normalizeRoPhone("call me"), null);
});

/* Address ---------------------------------------------------------------- */

test("CheckoutAddressSchema normalises email and phone and drops empty optional fields", () => {
  const parsed = CheckoutAddressSchema.parse(address());

  assert.equal(parsed.email, "ana.popescu@example.com");
  assert.equal(parsed.phone, "+40721123456");
  assert.equal(parsed.address2, undefined);
  assert.equal(parsed.province, undefined);
  assert.equal(parsed.countryCode, CHECKOUT_COUNTRY_CODE);
});

test("CheckoutAddressSchema rejects a bad phone, postal code, country, and unknown key", () => {
  assert.equal(CheckoutAddressSchema.safeParse(address({ phone: "12345" })).success, false);
  assert.equal(
    CheckoutAddressSchema.safeParse(address({ postalCode: "03010" })).success,
    false,
  );
  assert.equal(
    CheckoutAddressSchema.safeParse(address({ countryCode: "de" })).success,
    false,
  );
  assert.equal(
    CheckoutAddressSchema.safeParse(address({ customerId: "cus_123" })).success,
    false,
  );
  assert.equal(
    CheckoutAddressSchema.safeParse(address({ email: "not-an-email" })).success,
    false,
  );
  assert.equal(CheckoutAddressSchema.safeParse(address({ address1: "abc" })).success, false);
});

test("toMedusaAddress maps to the Store API shape with no client ids", () => {
  const parsed = CheckoutAddressSchema.parse(address());
  const medusa = toMedusaAddress(parsed);

  assert.deepEqual(medusa, {
    first_name: "Ana",
    last_name: "Popescu",
    phone: "+40721123456",
    address_1: "Str. Franceză 12",
    address_2: null,
    city: "București",
    province: null,
    postal_code: "030101",
    country_code: "ro",
  });
});

/* Shipping --------------------------------------------------------------- */

const option = (overrides = {}) => ({
  id: "so_01HXFLATRATE000000000",
  name: "Standard delivery",
  // Medusa answers major units; the summary is bani.
  amount: 25,
  insufficient_inventory: false,
  ...overrides,
});

test("summarizeShippingOptions sorts by price and returns bani", () => {
  const summaries = summarizeShippingOptions([
    option({ id: "so_01HXEXPRESS00000000", name: "Express", amount: 45 }),
    option(),
    option({ id: "so_01HXPICKUP000000000", name: "Pickup", amount: 0 }),
  ]);

  assert.deepEqual(
    summaries.map((entry) => [entry.name, entry.amount]),
    [
      ["Pickup", 0],
      ["Standard delivery", 2500],
      ["Express", 4500],
    ],
  );
});

test("summarizeShippingOptions drops unusable options", () => {
  const summaries = summarizeShippingOptions([
    option({ id: null }),
    option({ id: "so_01HXBROKEN000000000", amount: Number.NaN }),
    option({ id: "so_01HXNEGATIVE0000000", amount: -1 }),
    option({ id: "so_01HXOUTOFSTOCK00000", insufficient_inventory: true }),
    option({ id: "so_01HXNONAME000000000", name: "   " }),
    option({ id: "variant_01HXWRONG000000" }),
    option({ id: "so_01HXDUPLICATE0000000" }),
    option({ id: "so_01HXDUPLICATE0000000" }),
  ]);

  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].id, "so_01HXDUPLICATE0000000");
});

test("summarizeShippingOptions caps the list", () => {
  const many = Array.from({ length: 15 }, (_, index) =>
    option({
      id: `so_01HXOPTION${String(index).padStart(9, "0")}`,
      name: `Option ${index}`,
      amount: index * 100,
    }),
  );

  assert.equal(summarizeShippingOptions(many).length, 10);
});

test("findShippingOption only matches an id the server listed", () => {
  const summaries = summarizeShippingOptions([option()]);

  assert.equal(findShippingOption(summaries, "so_01HXFLATRATE000000000")?.amount, 2500);
  assert.equal(findShippingOption(summaries, "so_01HXOTHERRATE00000000"), null);
  assert.equal(findShippingOption(summaries, "cart_123"), null);
});

/* Payment ---------------------------------------------------------------- */

test("summarizeCardProviders keeps only enabled Stripe providers", () => {
  const providers = summarizeCardProviders([
    { id: "pp_stripe_stripe", is_enabled: true },
    { id: "pp_stripe_stripe", is_enabled: true },
    { id: "pp_system_default", is_enabled: true },
    { id: "pp_stripe_stripe", is_enabled: false },
    { id: null },
  ]);

  assert.deepEqual(
    providers.map((provider) => provider.id),
    ["pp_stripe_stripe"],
  );
});

test("payment and shipping id guards reject foreign prefixes", () => {
  assert.equal(isPaymentProviderId("pp_stripe_stripe"), true);
  assert.equal(isPaymentProviderId("pp_system_default"), true);
  assert.equal(isPaymentProviderId("stripe"), false);
  assert.equal(isShippingOptionId("so_01HXFLATRATE000000000"), true);
  assert.equal(isShippingOptionId("sm_01HXFLATRATE000000000"), false);
});

/* Readiness -------------------------------------------------------------- */

test("checkoutReadiness lists every blocker and clears when all are met", () => {
  const empty = checkoutReadiness({
    itemCount: 0,
    email: null,
    hasShippingAddress: false,
    shippingMethodCount: 0,
    cardProviderCount: 0,
  });

  assert.equal(empty.ready, false);
  assert.deepEqual(empty.blockers, [
    "empty_cart",
    "missing_email",
    "missing_address",
    "missing_shipping",
    "no_payment_provider",
  ]);

  const ready = checkoutReadiness({
    itemCount: 2,
    email: "ana@example.com",
    hasShippingAddress: true,
    shippingMethodCount: 1,
    cardProviderCount: 1,
  });

  assert.equal(ready.ready, true);
  assert.deepEqual(ready.blockers, []);
});

/* Error mapping ---------------------------------------------------------- */

test("checkoutErrorKey maps failures to translation keys without leaking detail", () => {
  assert.equal(checkoutErrorKey("invalid_address"), "errorAddress");
  assert.equal(checkoutErrorKey("no_shipping_options"), "errorShipping");
  assert.equal(checkoutErrorKey("invalid_shipping_option"), "errorShipping");
  assert.equal(checkoutErrorKey("payment_unavailable"), "errorPayment");
  assert.equal(checkoutErrorKey("cart_rejected"), "errorStale");
  assert.equal(checkoutErrorKey("checkout_failed"), "errorGeneric");
  assert.equal(checkoutErrorKey("something_else"), "errorGeneric");
});

/* Payment session secrets ------------------------------------------------- */

test("isPaymentClientSecret accepts Stripe PaymentIntent and SetupIntent secrets only", () => {
  assert.equal(isPaymentClientSecret("pi_3Nabc123_secret_xyz789"), true);
  assert.equal(isPaymentClientSecret("seti_3Nabc123_secret_xyz789"), true);
  assert.equal(isPaymentClientSecret("pi_3Nabc123"), false);
  assert.equal(isPaymentClientSecret("sk_test_abc"), false);
  assert.equal(isPaymentClientSecret("pi_3Nabc123_secret_" + "x".repeat(220)), false);
  assert.equal(isPaymentClientSecret(null), false);
});

test("findPaymentClientSecret matches the chosen provider and ignores the rest", () => {
  const sessions = [
    { provider_id: "pp_system_default", data: { client_secret: "pi_sys_secret_abc" } },
    { provider_id: "pp_stripe_stripe", data: { client_secret: "pi_3Nabc_secret_xyz" } },
    { provider_id: "pp_stripe_stripe", data: { client_secret: "not-a-secret" } },
  ];

  assert.equal(
    findPaymentClientSecret(sessions, "pp_stripe_stripe"),
    "pi_3Nabc_secret_xyz",
  );
  assert.equal(findPaymentClientSecret(sessions, "pp_other_provider"), null);
  assert.equal(findPaymentClientSecret([], "pp_stripe_stripe"), null);
  assert.equal(
    findPaymentClientSecret([{ provider_id: "pp_stripe_stripe", data: {} }], "pp_stripe_stripe"),
    null,
  );
});

// --- the checkout guard's expectations -------------------------------------
//
// Regression gate, not a policy test: `saveCheckoutAddress` and
// `selectCheckoutShippingOption` once verified Medusa's answer with guest
// expectations (`cartExpectations(regionId)`), which expects `customer_id` to be
// null. A signed-in customer's cart is bound to them at sign-in, so
// `verifyCart` answered `customer_mismatch` *after* the address or shipping
// method had already been saved: the checkout steps were unusable signed-in.
// The dangerous shape is a one-argument call, so the gate bans it outright —
// the session-aware `cartExpectationsForRegion` is the only correct source.

test("no checkout module verifies a cart with guest expectations", () => {
  const dir = new URL("../src/lib/checkout/", import.meta.url);
  const offenders = readdirSync(dir)
    .filter((name) => name.endsWith(".ts"))
    .filter((name) => /(^|[^A-Za-z])cartExpectations\(/.test(readFileSync(new URL(name, dir), "utf8")));

  assert.deepEqual(offenders, [], "use cartExpectationsForRegion (session-aware) in checkout");
});
