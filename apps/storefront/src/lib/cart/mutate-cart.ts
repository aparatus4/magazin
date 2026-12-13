import "server-only";
import type { HttpTypes } from "@medusajs/types";
import { ProductMetaV1Schema } from "@forma/contracts/product";
import { getRomaniaRegion } from "../medusa/queries/catalog";
import { getMedusaClient } from "../medusa/sdk.server";
import { ensureCart } from "./create-cart";
import {
  acceptCart,
  cartExpectationsForRegion,
  CART_FIELDS,
  getCart,
  loadCart,
  type LoadedCart,
} from "./get-cart";
import {
  CartError,
  MAX_CART_QUANTITY,
  isVariantId,
  parseQuantity,
  resolveLineChange,
  type CartLineIntent,
} from "./policy";

/**
 * Every mutation follows the same order: parse the input, load the server cart,
 * re-verify it (region, channel, customer, lines, totals), re-check the product
 * against the Store API catalogue, then mutate and verify Medusa's response.
 *
 * The client only ever supplies ids and intents. Prices, quantities, regional
 * totals, and ownership come from Medusa; nothing is taken from the form.
 */

const VARIANT_FIELDS = "id,handle,title,metadata,*variants,*variants.calculated_price";

interface PurchasableVariant {
  product: HttpTypes.StoreProduct;
  variant: HttpTypes.StoreProductVariant;
}

/**
 * The Store API is scoped by the publishable key, so a variant that belongs to
 * another sales channel is simply not returned. A product with malformed
 * `metadata.forma` or without a positive calculated price in this region is
 * not sellable online.
 */
async function findPurchasableVariant(
  variantId: string,
  regionId: string,
): Promise<PurchasableVariant | null> {
  const { products } = await getMedusaClient().store.product.list({
    variants: { id: variantId },
    region_id: regionId,
    limit: 1,
    fields: VARIANT_FIELDS,
  });

  const product = products[0];
  if (!product) return null;

  const meta = ProductMetaV1Schema.safeParse((product.metadata ?? {}).forma);
  if (!meta.success) return null;

  const variant = product.variants?.find((candidate) => candidate.id === variantId);
  const price = variant?.calculated_price?.calculated_amount;

  if (!variant || typeof price !== "number" || price <= 0) return null;

  return { product, variant };
}

async function expectationsForCurrentRegion() {
  const region = await getRomaniaRegion();
  if (!region) throw new CartError("region_unavailable");
  return cartExpectationsForRegion(region.id);
}

export interface AddLineItemInput {
  variantId: string;
  /** Raw form value; validated here rather than trusted from the action. */
  quantity: unknown;
}

export async function addLineItem({
  variantId,
  quantity,
}: AddLineItemInput): Promise<LoadedCart> {
  const parsedQuantity = parseQuantity(quantity);
  if (parsedQuantity === null) throw new CartError("invalid_quantity");
  if (!isVariantId(variantId)) throw new CartError("invalid_variant");

  const expectations = await expectationsForCurrentRegion();

  const purchasable = await findPurchasableVariant(variantId, expectations.regionId);
  if (!purchasable) throw new CartError("variant_unavailable");

  const loaded = await ensureCart();
  const current = acceptCart(loaded.cart, expectations);

  if (current.summary.itemCount + parsedQuantity > MAX_CART_QUANTITY) {
    throw new CartError("item_limit");
  }

  const { cart } = await getMedusaClient().store.cart.createLineItem(
    current.cart.id,
    { variant_id: variantId, quantity: parsedQuantity },
    { fields: CART_FIELDS },
  );

  return acceptCart(cart, expectations);
}

/**
 * Quantity buttons submit an intent, not a target quantity: the new value is
 * derived from the server cart so a crafted POST cannot set an arbitrary one.
 */
export async function updateLineItem(
  lineItemId: string,
  intent: CartLineIntent,
): Promise<LoadedCart> {
  const loaded = await getCart();
  if (!loaded) throw new CartError("missing_cart");

  const line = loaded.summary.lines.find((candidate) => candidate.id === lineItemId);
  if (!line) throw new CartError("unknown_line");

  const change = resolveLineChange(line.quantity, intent);
  if (change.action === "remove") return removeLineItem(lineItemId);

  const expectations = await expectationsForCurrentRegion();

  // A line that was valid when added can be unpublished or re-priced later;
  // re-check eligibility before extending it.
  const purchasable = await findPurchasableVariant(line.variantId, expectations.regionId);
  if (!purchasable) throw new CartError("variant_unavailable");

  const { cart } = await getMedusaClient().store.cart.updateLineItem(
    loaded.cart.id,
    lineItemId,
    { quantity: change.quantity },
    { fields: CART_FIELDS },
  );

  return acceptCart(cart, expectations);
}

export async function removeLineItem(lineItemId: string): Promise<LoadedCart> {
  const loaded = await getCart();
  if (!loaded) throw new CartError("missing_cart");
  if (!loaded.summary.lines.some((line) => line.id === lineItemId)) {
    throw new CartError("unknown_line");
  }

  const expectations = await expectationsForCurrentRegion();

  await getMedusaClient().store.cart.deleteLineItem(loaded.cart.id, lineItemId);

  // The delete response carries only the deleted id; re-read so the page,
  // totals, and guard all describe the same post-mutation cart.
  const refreshed = await loadCart(loaded.cart.id);
  if (!refreshed) throw new CartError("cart_rejected");

  return acceptCart(refreshed.cart, expectations);
}
