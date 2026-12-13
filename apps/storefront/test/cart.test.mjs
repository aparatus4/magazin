import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CART_COOKIE_MAX_AGE_SECONDS,
  CART_COOKIE_NAME,
  CartError,
  MAX_CART_QUANTITY,
  MAX_LINE_QUANTITY,
  cartCookieOptions,
  cartErrorKey,
  isCartId,
  isLineItemId,
  isVariantId,
  parseQuantity,
  resolveLineChange,
  summarizeCart,
  verifyCart,
} from "../src/lib/cart/policy.ts";

const REGION = "reg_01FORMAROMANIA000000000";
const CHANNEL = "sc_01FORMASTOREFRONT000000";

const line = (overrides = {}) => ({
  id: "cali_01HXPORCELAIN000001",
  variant_id: "variant_01HXLGHPORCELAIN01",
  product_handle: "halo-lamp",
  product_title: "Halo Lamp",
  variant_title: "Porcelain",
  thumbnail: null,
  quantity: 2,
  // Medusa amounts are major units (420.00 RON); the summary is bani.
  unit_price: 420,
  total: 840,
  subtotal: 694.21,
  ...overrides,
});

const cart = (overrides = {}) => ({
  id: "cart_01HXCART0000000000AA",
  region_id: REGION,
  customer_id: null,
  sales_channel_id: CHANNEL,
  currency_code: "ron",
  completed_at: null,
  email: "buyer@example.com",
  items: [],
  item_total: 0,
  item_subtotal: 0,
  total: 0,
  subtotal: 0,
  tax_total: 0,
  discount_total: 0,
  shipping_total: 0,
  shipping_subtotal: 0,
  ...overrides,
});

const cartWithLine = (lineOverrides = {}, cartOverrides = {}) => {
  const item = line(lineOverrides);
  return cart({
    items: [item],
    item_total: item.total,
    item_subtotal: item.subtotal,
    subtotal: item.subtotal,
    tax_total: item.total - item.subtotal,
    total: item.total,
    ...cartOverrides,
  });
};

const EXPECTATIONS = { regionId: REGION, salesChannelId: CHANNEL, customerId: null };

const violations = (value, expectations = EXPECTATIONS) =>
  verifyCart(value, expectations);

// --- cookie contract -------------------------------------------------------

test("cart cookie is HttpOnly, SameSite=Lax, and production-only Secure", () => {
  const development = cartCookieOptions(false);
  const production = cartCookieOptions(true);

  assert.equal(CART_COOKIE_NAME, "forma_cart");
  assert.equal(development.httpOnly, true);
  assert.equal(development.sameSite, "lax");
  assert.equal(development.secure, false);
  assert.equal(production.secure, true);
  assert.equal(development.path, "/");
  assert.equal(development.maxAge, CART_COOKIE_MAX_AGE_SECONDS);
  assert.equal(production.maxAge, CART_COOKIE_MAX_AGE_SECONDS);
  assert.ok(CART_COOKIE_MAX_AGE_SECONDS >= 60 * 60 * 24 * 7);
});

// --- id + quantity parsing -------------------------------------------------

test("only real Medusa id shapes are accepted", () => {
  assert.equal(isCartId("cart_01HXCART0000000000AA"), true);
  assert.equal(isVariantId("variant_01HXLGHPORCELAIN01"), true);
  assert.equal(isLineItemId("cali_01HXPORCELAIN000001"), true);

  for (const bad of ["", "cart_", "cart_short", "item_01HXPORCELAIN000001", "cart_../../etc", 42, null]) {
    assert.equal(isCartId(bad), false, `expected ${JSON.stringify(bad)} to be rejected`);
  }

  // The line-item model prefix is `cali`; a cart id is never a line-item id.
  assert.equal(isLineItemId("cart_01HXCART0000000000AA"), false);
  assert.equal(isVariantId("cart_01HXCART0000000000AA"), false);
});

test("quantities are bounded integers", () => {
  assert.equal(parseQuantity("3"), 3);
  assert.equal(parseQuantity(1), 1);
  assert.equal(parseQuantity(" 2 "), 2);
  assert.equal(parseQuantity(MAX_LINE_QUANTITY), MAX_LINE_QUANTITY);

  for (const bad of [0, -1, 1.5, MAX_LINE_QUANTITY + 1, "1.5", "0", "abc", "", null, undefined, {}, "10junk"]) {
    assert.equal(parseQuantity(bad), null, `expected ${JSON.stringify(bad)} to be rejected`);
  }
});

// --- guard -----------------------------------------------------------------

test("a well-formed guest cart passes every check", () => {
  assert.deepEqual(violations(cart()), []);
  assert.deepEqual(violations(cartWithLine()), []);
});

test("completed, foreign-region, or non-RON carts are rejected", () => {
  assert.ok(violations(cart({ completed_at: "2026-11-30T10:00:00Z" })).includes("completed"));
  assert.ok(
    violations(cart({ region_id: "reg_01HXOTHER" })).includes("region_mismatch"),
  );
  assert.ok(violations(cart({ currency_code: "usd" })).includes("currency_mismatch"));
  assert.ok(violations(cart({ id: "cart_bad" })).includes("invalid_cart_id"));
});

test("sales channel is required, and enforced when one is configured", () => {
  assert.ok(
    violations(cart({ sales_channel_id: null })).includes("sales_channel_missing"),
  );
  assert.ok(
    violations(cart({ sales_channel_id: "sc_01HXOTHERCHANNEL00000" })).includes(
      "sales_channel_mismatch",
    ),
  );

  // Without a configured channel only presence is required.
  assert.deepEqual(
    violations(cart({ sales_channel_id: "sc_01HXANYCHANNEL0000000" }), {
      regionId: REGION,
    }),
    [],
  );
});

test("a cart owned by a customer cannot be read as a guest or by another customer", () => {
  const owned = cart({ customer_id: "cus_01HXCUSTOMER00000000" });

  assert.ok(violations(owned).includes("customer_mismatch"));
  assert.ok(
    violations(owned, { ...EXPECTATIONS, customerId: "cus_01HXSOMEONEELSE00" }).includes(
      "customer_mismatch",
    ),
  );
  assert.deepEqual(
    violations(owned, { ...EXPECTATIONS, customerId: "cus_01HXCUSTOMER00000000" }),
    [],
  );

  // A signed-in customer must not keep using an anonymous cart.
  assert.ok(
    violations(cart(), { ...EXPECTATIONS, customerId: "cus_01HXCUSTOMER00000000" }).includes(
      "customer_mismatch",
    ),
  );
});

test("an adopted cart is bound through its metadata marker", () => {
  const CUSTOMER = "cus_01HXCUSTOMER00000000";
  const marked = cart({ metadata: { forma_customer_id: CUSTOMER } });

  // A guest must not read a cart adopted by a customer.
  assert.ok(violations(marked).includes("customer_mismatch"));

  // Another customer cannot read it either.
  assert.ok(
    violations(marked, { ...EXPECTATIONS, customerId: "cus_01HXSOMEONEELSE00" }).includes(
      "customer_mismatch",
    ),
  );

  // The owning customer can.
  assert.deepEqual(violations(marked, { ...EXPECTATIONS, customerId: CUSTOMER }), []);

  // A signed-in customer with an unmarked guest cart is rejected.
  assert.ok(
    violations(cart(), { ...EXPECTATIONS, customerId: CUSTOMER }).includes("customer_mismatch"),
  );
});

test("malformed line items are rejected", () => {
  assert.ok(violations(cartWithLine({ id: "item_01HXPORCELAIN000001" })).includes("invalid_line_item"));
  assert.ok(violations(cartWithLine({ variant_id: "sku-123" })).includes("invalid_line_item"));
  assert.ok(violations(cartWithLine({ quantity: 0 })).includes("invalid_line_item"));
  assert.ok(violations(cartWithLine({ quantity: 1.5 })).includes("invalid_line_item"));
  assert.ok(violations(cartWithLine({ unit_price: -1 })).includes("invalid_line_item"));
});

test("stored totals must agree with the lines", () => {
  assert.ok(
    violations(cartWithLine({}, { item_total: 1 })).includes("invalid_totals"),
    "a cart total that no longer matches its lines is rejected",
  );
  assert.ok(
    violations(cartWithLine({}, { subtotal: 1 })).includes("invalid_totals"),
    "a subtotal that ignores the shipping base is rejected",
  );
  assert.ok(
    !violations(
      cartWithLine(
        { unit_price: 755, total: 755, subtotal: 623.96694214876035 },
        {
          item_total: 755,
          item_subtotal: 623.96694214876035,
          subtotal: 623.96694214876035,
          tax_total: 131.03305785123966,
          total: 755,
        },
      ),
    ).includes("invalid_totals"),
    "tax-inclusive fractional bani from Medusa are accepted",
  );
  assert.ok(
    violations(cart({ item_total: -1 })).includes("invalid_totals"),
    "negative totals are rejected",
  );
  assert.ok(
    violations(cart({ item_total: Number.NaN })).includes("invalid_totals"),
    "NaN totals are rejected",
  );

  const withShipping = cartWithLine({}, {
    shipping_total: 25,
    shipping_subtotal: 20.66,
    subtotal: 694.21 + 20.66,
    total: 840 + 25,
  });
  assert.deepEqual(violations(withShipping), []);
});

test("basket-wide caps are enforced", () => {
  const lines = Array.from({ length: 6 }, (_, index) =>
    line({ id: `cali_01HXLINE0000000000${index}`, quantity: MAX_LINE_QUANTITY }),
  );
  const oversized = cart({
    items: lines,
    item_total: 6 * MAX_LINE_QUANTITY * 420,
    item_subtotal: 6 * MAX_LINE_QUANTITY * 694.21,
    subtotal: 6 * MAX_LINE_QUANTITY * 694.21,
    total: 6 * MAX_LINE_QUANTITY * 420,
  });

  assert.ok(
    MAX_LINE_QUANTITY * 6 > MAX_CART_QUANTITY,
    "fixture must exceed the cart cap",
  );
  assert.ok(violations(oversized).includes("line_limit"));
});

// --- summary DTO -----------------------------------------------------------

test("summary exposes RON totals and never leaks personal data", () => {
  const summary = summarizeCart(cartWithLine());

  assert.ok(summary);
  assert.equal(summary.currencyCode, "RON");
  assert.equal(summary.itemCount, 2);
  assert.equal(summary.lines.length, 1);
  assert.equal(summary.lines[0].handle, "halo-lamp");
  assert.equal(summary.lines[0].unitPrice, 42000);
  assert.equal(summary.lines[0].lineTotal, 84000);
  assert.equal(summary.totals.total, 84000);

  const serialized = JSON.stringify(summary);
  assert.equal(serialized.includes("buyer@example.com"), false);
  assert.equal("email" in summary, false);
  assert.equal("customer_id" in summary, false);
});

test("summary is null for money it cannot trust", () => {
  assert.equal(summarizeCart(cart({ total: Number.NaN })), null);
  assert.equal(summarizeCart(cart({ total: -1 })), null);
  assert.equal(summarizeCart(cart({ id: "nope" })), null);
  assert.equal(summarizeCart(cartWithLine({ total: null, item_total: null })), null);

  const empty = summarizeCart(cart());
  assert.ok(empty);
  assert.equal(empty.itemCount, 0);
  assert.deepEqual(empty.lines, []);
});

// --- line intents ----------------------------------------------------------

test("quantity intents derive the next value from the server cart", () => {
  assert.deepEqual(resolveLineChange(2, "increase"), { action: "set", quantity: 3 });
  assert.deepEqual(resolveLineChange(MAX_LINE_QUANTITY, "increase"), {
    action: "set",
    quantity: MAX_LINE_QUANTITY,
  });
  assert.deepEqual(resolveLineChange(2, "decrease"), { action: "set", quantity: 1 });
  assert.deepEqual(resolveLineChange(1, "decrease"), { action: "remove" });
  assert.deepEqual(resolveLineChange(4, "remove"), { action: "remove" });
});

// --- error mapping ---------------------------------------------------------

test("failure codes map to the four customer-facing messages", () => {
  assert.equal(cartErrorKey("variant_unavailable"), "errorUnavailable");
  assert.equal(cartErrorKey("invalid_quantity"), "errorQuantity");
  assert.equal(cartErrorKey("item_limit"), "errorLimit");
  assert.equal(cartErrorKey("cart_rejected"), "errorStale");
  assert.equal(cartErrorKey("something_else"), "errorGeneric");
});

test("CartError carries only a code", () => {
  const error = new CartError("variant_unavailable");
  assert.equal(error.code, "variant_unavailable");
  assert.equal(error.message.includes("cart_"), false);
  assert.equal(error.name, "CartError");
});
