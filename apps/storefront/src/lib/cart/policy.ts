/**
 * Cart contract shared by the server-only cart layer and its unit tests.
 *
 * Pure by design: no `server-only`, no `next/headers`, and no `process.env`.
 * The cookie store lives in `cookie.ts`; the Medusa reads live in
 * `get-cart.ts` / `create-cart.ts` / `mutate-cart.ts`. Keeping the decisions
 * here lets `node --test` exercise the guard without a live backend.
 */

import { fromMedusaAmount } from "@forma/contracts/money"

/** Opaque Medusa cart id. `HttpOnly`, so the browser can never read or edit it. */
export const CART_COOKIE_NAME = "forma_cart";
export const CART_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

/** One line of a basket, not a wholesale order: keep the per-line cap small. */
export const MAX_LINE_QUANTITY = 10;
export const MAX_CART_QUANTITY = 50;
export const MAX_CART_LINES = 25;

/** Checkout is RON-only at launch; EUR is display-only. */
export const CART_CURRENCY = "ron";

/**
 * The Store API omits a cart's `customer_id`, so adoption stamps the owning
 * customer id into cart metadata and the guard reads it from there.
 */
export const CART_CUSTOMER_METADATA_KEY = "forma_customer_id";

const CART_ID_PATTERN = /^cart_[0-9A-Za-z]{6,64}$/;
const VARIANT_ID_PATTERN = /^variant_[0-9A-Za-z]{6,64}$/;
/** Medusa's cart line-item model uses the `cali` prefix, not `item`. */
const LINE_ITEM_ID_PATTERN = /^cali_[0-9A-Za-z]{6,64}$/;

export type CartErrorCode =
  | "missing_cart"
  | "cart_rejected"
  | "invalid_quantity"
  | "invalid_variant"
  | "variant_unavailable"
  | "unknown_line"
  | "item_limit"
  | "region_unavailable";

export class CartError extends Error {
  readonly code: CartErrorCode;

  constructor(code: CartErrorCode) {
    // Codes only: no cart id, price, or customer data in a logged message.
    super(`Cart operation rejected: ${code}`);
    this.name = "CartError";
    this.code = code;
  }
}

export type CartViolation =
  | "invalid_cart_id"
  | "completed"
  | "region_mismatch"
  | "currency_mismatch"
  | "sales_channel_missing"
  | "sales_channel_mismatch"
  | "customer_mismatch"
  | "invalid_line_item"
  | "line_limit"
  | "invalid_totals";

export interface CartLineLike {
  id?: string | null;
  variant_id?: string | null;
  product_handle?: string | null;
  title?: string | null;
  product_title?: string | null;
  variant_title?: string | null;
  thumbnail?: string | null;
  quantity?: number | null;
  unit_price?: number | null;
  total?: number | null;
  subtotal?: number | null;
  item_total?: number | null;
  item_subtotal?: number | null;
}

export interface CartLike {
  id?: string | null;
  region_id?: string | null;
  customer_id?: string | null;
  sales_channel_id?: string | null;
  metadata?: Record<string, unknown> | null;
  currency_code?: string | null;
  completed_at?: string | Date | null;
  items?: CartLineLike[] | null;
  item_total?: number | null;
  item_subtotal?: number | null;
  total?: number | null;
  subtotal?: number | null;
  tax_total?: number | null;
  discount_total?: number | null;
  shipping_total?: number | null;
  shipping_subtotal?: number | null;
}

export interface CartExpectations {
  /** The Romania region the storefront renders. */
  regionId: string;
  /** Enforced when configured; the publishable key already scopes the channel. */
  salesChannelId?: string | null;
  /** Signed-in customer id, once accounts exist. Guest carts have no customer. */
  customerId?: string | null;
}

export interface CartSummaryLine {
  id: string;
  variantId: string;
  title: string;
  variantTitle: string | null;
  handle: string | null;
  thumbnail: string | null;
  quantity: number;
  /** Integer minor units (bani), authoritative. */
  unitPrice: number;
  lineTotal: number;
}

export interface CartSummary {
  id: string;
  currencyCode: "RON";
  itemCount: number;
  lines: CartSummaryLine[];
  totals: {
    itemTotal: number;
    itemSubtotal: number;
    taxTotal: number;
    discountTotal: number;
    shippingTotal: number;
    total: number;
  };
}

export const isCartId = (value: unknown): value is string =>
  typeof value === "string" && CART_ID_PATTERN.test(value);

export const isVariantId = (value: unknown): value is string =>
  typeof value === "string" && VARIANT_ID_PATTERN.test(value);

export const isLineItemId = (value: unknown): value is string =>
  typeof value === "string" && LINE_ITEM_ID_PATTERN.test(value);

/** Cookie flags required by PLAN §6: Secure, HttpOnly, SameSite=Lax. */
export function cartCookieOptions(secure: boolean) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure,
    path: "/",
    maxAge: CART_COOKIE_MAX_AGE_SECONDS,
    priority: "high" as const,
  };
}

/**
 * Accepts a form value (string) or a number. Rejects fractions, signs, and
 * anything above the per-line cap so a crafted POST cannot create a huge basket.
 */
export function parseQuantity(value: unknown): number | null {
  const quantity =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d{1,2}$/.test(value.trim())
        ? Number(value.trim())
        : Number.NaN;

  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_LINE_QUANTITY) {
    return null;
  }

  return quantity;
}

/**
 * Medusa computes tax-inclusive totals with BigNumber division (e.g. a
 * 75,500 bani line at 21% VAT has a 62,396.694… bani net subtotal), so cart
 * amounts are finite numbers, not necessarily integers. Anything negative,
 * non-finite, or absurdly large is still rejected, and comparisons use a
 * one-ban tolerance so float sums cannot fail an honest cart.
 */
const MAX_CART_AMOUNT = 100_000_000_000;

const isMoney = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= MAX_CART_AMOUNT;

const moneyEquals = (left: number, right: number): boolean =>
  Math.abs(left - right) < 0.01;

const lineTotal = (line: CartLineLike): number | null => {
  const value = line.total ?? line.item_total;
  return isMoney(value) ? value : null;
};

const lineSubtotal = (line: CartLineLike): number | null => {
  const value = line.subtotal ?? line.item_subtotal;
  return isMoney(value) ? value : null;
};

/**
 * The customer a cart is bound to, or null for a guest cart. `customer_id` is
 * used when Medusa returns it; the adoption marker is the binding the Store API
 * actually makes available.
 */
export function cartBoundCustomerId(cart: CartLike): string | null {
  if (typeof cart.customer_id === "string" && cart.customer_id.length > 0) {
    return cart.customer_id;
  }

  const marker = cart.metadata?.[CART_CUSTOMER_METADATA_KEY];

  return typeof marker === "string" && marker.length > 0 ? marker : null;
}

/**
 * Every rule the cart layer applies before a mutation and again on the
 * response. Returns violation codes (never values) so callers can log safely
 * and tests can assert precisely.
 */
export function verifyCart(
  cart: CartLike,
  expectations: CartExpectations,
): CartViolation[] {
  const violations = new Set<CartViolation>();

  if (!isCartId(cart.id)) violations.add("invalid_cart_id");
  if (cart.completed_at !== null && cart.completed_at !== undefined) {
    violations.add("completed");
  }
  if (!cart.region_id || cart.region_id !== expectations.regionId) {
    violations.add("region_mismatch");
  }
  if ((cart.currency_code ?? "").toLowerCase() !== CART_CURRENCY) {
    violations.add("currency_mismatch");
  }

  if (!cart.sales_channel_id) {
    violations.add("sales_channel_missing");
  } else if (
    expectations.salesChannelId &&
    cart.sales_channel_id !== expectations.salesChannelId
  ) {
    violations.add("sales_channel_mismatch");
  }

  // A guest cart has no customer. A cart that belongs to someone must belong to
  // the signed-in customer; once attached, it must never be re-read as a guest.
  // The Store API omits `customer_id`, so the adoption marker is the binding.
  if (cartBoundCustomerId(cart) !== (expectations.customerId ?? null)) {
    violations.add("customer_mismatch");
  }

  const items = cart.items ?? [];
  if (items.length > MAX_CART_LINES) violations.add("line_limit");

  let units = 0;
  let itemTotalSum = 0;
  let itemSubtotalSum = 0;
  let totalsComplete = true;

  for (const line of items) {
    if (!isLineItemId(line.id) || !isVariantId(line.variant_id)) {
      violations.add("invalid_line_item");
    }

    const quantity = line.quantity;
    if (!Number.isInteger(quantity) || (quantity as number) < 1 || (quantity as number) > MAX_LINE_QUANTITY) {
      violations.add("invalid_line_item");
    } else {
      units += quantity as number;
    }

    if (!isMoney(line.unit_price)) violations.add("invalid_line_item");

    const total = lineTotal(line);
    const subtotal = lineSubtotal(line);
    if (total === null || subtotal === null) {
      totalsComplete = false;
    } else {
      itemTotalSum += total;
      itemSubtotalSum += subtotal;
    }
  }

  if (units > MAX_CART_QUANTITY) violations.add("line_limit");

  // Cart totals are the server's answer. Never accept a cart whose stored
  // totals disagree with its own lines: that is the state a tampered price
  // would need to produce.
  const cartItemTotal = cart.item_total;
  const cartItemSubtotal = cart.item_subtotal;
  const cartSubtotal = cart.subtotal;
  const cartTotal = cart.total;
  const cartTaxTotal = cart.tax_total;
  const cartDiscountTotal = cart.discount_total;
  const cartShippingTotal = cart.shipping_total;
  const cartShippingSubtotal = cart.shipping_subtotal;

  if (
    !isMoney(cartItemTotal) ||
    !isMoney(cartItemSubtotal) ||
    !isMoney(cartTotal) ||
    !isMoney(cartSubtotal) ||
    !isMoney(cartTaxTotal) ||
    !isMoney(cartDiscountTotal) ||
    !isMoney(cartShippingTotal) ||
    !isMoney(cartShippingSubtotal)
  ) {
    violations.add("invalid_totals");
  } else {
    if (totalsComplete) {
      if (!moneyEquals(cartItemTotal, itemTotalSum)) violations.add("invalid_totals");
      if (!moneyEquals(cartItemSubtotal, itemSubtotalSum)) violations.add("invalid_totals");
    }
    if (!moneyEquals(cartSubtotal, cartItemSubtotal + cartShippingSubtotal)) {
      violations.add("invalid_totals");
    }
  }

  return [...violations];
}

/**
 * Narrow DTO for the cart page. Deliberately excludes email, addresses, payment
 * collections, and provider state: the page renders lines and RON totals only.
 */
export function summarizeCart(cart: CartLike): CartSummary | null {
  if (!isCartId(cart.id)) return null;

  const itemTotal = cart.item_total;
  const itemSubtotal = cart.item_subtotal;
  const taxTotal = cart.tax_total;
  const discountTotal = cart.discount_total;
  const shippingTotal = cart.shipping_total;
  const total = cart.total;

  if (
    !isMoney(itemTotal) ||
    !isMoney(itemSubtotal) ||
    !isMoney(taxTotal) ||
    !isMoney(discountTotal) ||
    !isMoney(shippingTotal) ||
    !isMoney(total)
  ) {
    return null;
  }

  const lines: CartSummaryLine[] = [];

  for (const line of cart.items ?? []) {
    if (!isLineItemId(line.id) || !isVariantId(line.variant_id)) return null;
    if (!Number.isInteger(line.quantity) || !isMoney(line.unit_price)) return null;

    const total = lineTotal(line);
    if (total === null) return null;

    lines.push({
      id: line.id,
      variantId: line.variant_id,
      title: line.product_title ?? line.title ?? "—",
      variantTitle: line.variant_title ?? null,
      handle: line.product_handle ?? null,
      thumbnail: line.thumbnail ?? null,
      quantity: line.quantity as number,
      // Medusa carries major-unit amounts; the summary and every formatter are
      // bani. The guard above already ran on Medusa's own numbers.
      unitPrice: fromMedusaAmount(line.unit_price),
      lineTotal: fromMedusaAmount(total),
    });
  }

  return {
    id: cart.id,
    currencyCode: "RON",
    itemCount: lines.reduce((sum, line) => sum + line.quantity, 0),
    lines,
    totals: {
      itemTotal: fromMedusaAmount(itemTotal),
      itemSubtotal: fromMedusaAmount(itemSubtotal),
      taxTotal: fromMedusaAmount(taxTotal),
      discountTotal: fromMedusaAmount(discountTotal),
      shippingTotal: fromMedusaAmount(shippingTotal),
      total: fromMedusaAmount(total),
    },
  };
}

export type CartLineIntent = "increase" | "decrease" | "remove";

export type CartLineChange = { action: "set"; quantity: number } | { action: "remove" };

/**
 * Quantity buttons omit the target quantity on purpose: the new value is
 * derived from the server cart, never from the form.
 */
export function resolveLineChange(
  currentQuantity: number,
  intent: CartLineIntent,
): CartLineChange {
  if (intent === "remove") return { action: "remove" };

  if (intent === "increase") {
    return { action: "set", quantity: Math.min(currentQuantity + 1, MAX_LINE_QUANTITY) };
  }

  if (currentQuantity <= 1) return { action: "remove" };

  return { action: "set", quantity: currentQuantity - 1 };
}

/** Translation key for a failure code; unknown codes fall back to the generic copy. */
export function cartErrorKey(code: string): string {
  switch (code) {
    case "variant_unavailable":
    case "invalid_variant":
      return "errorUnavailable";
    case "invalid_quantity":
      return "errorQuantity";
    case "item_limit":
      return "errorLimit";
    case "missing_cart":
    case "unknown_line":
    case "cart_rejected":
      return "errorStale";
    case "rate_limited":
      return "errorThrottled";
    default:
      return "errorGeneric";
  }
}
