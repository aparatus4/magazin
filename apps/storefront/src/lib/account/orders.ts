import "server-only";
import type { HttpTypes } from "@medusajs/types";
import { fromMedusaAmount } from "@forma/contracts/money";
import { getMedusaClient } from "../medusa/sdk.server";
import { customerAuthHeaders, type CustomerSession } from "../auth/session";
import { ORDER_HISTORY_LIMIT, isAccountOrderId } from "../auth/policy";

/**
 * Customer order reads. The Store API scopes `/store/orders` to the
 * authenticated customer, but every read also checks `customer_id` against the
 * session here: a backend change or a shared token must never turn order
 * history into an IDOR.
 */

const ORDER_SUMMARY_FIELDS = [
  "id",
  "display_id",
  "customer_id",
  "status",
  "payment_status",
  "fulfillment_status",
  "created_at",
  "currency_code",
  "total",
].join(",");

const ORDER_DETAIL_FIELDS = [
  ORDER_SUMMARY_FIELDS,
  "email",
  "subtotal",
  "tax_total",
  "shipping_total",
  "discount_total",
  "*items",
  "*items.variant",
  "*shipping_address",
  "*shipping_methods",
].join(",");

export interface AccountOrderSummary {
  id: string;
  displayId: number | null;
  status: string | null;
  paymentStatus: string | null;
  fulfillmentStatus: string | null;
  createdAt: string;
  currencyCode: string;
  total: number;
}

export interface AccountOrderLine {
  id: string;
  title: string;
  variantTitle: string | null;
  quantity: number;
  unitPrice: number;
  total: number;
  thumbnail: string | null;
  handle: string | null;
}

export interface AccountShippingAddress {
  firstName: string | null;
  lastName: string | null;
  address1: string | null;
  address2: string | null;
  city: string | null;
  province: string | null;
  postalCode: string | null;
  countryCode: string | null;
}

export interface AccountOrderDetail extends AccountOrderSummary {
  email: string | null;
  subtotal: number;
  taxTotal: number;
  shippingTotal: number;
  items: AccountOrderLine[];
  shippingAddress: AccountShippingAddress | null;
}

const numberOrZero = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

/** Medusa answers major units; every page formats bani. */
const moneyOrZero = (value: unknown): number => fromMedusaAmount(numberOrZero(value));

const textOrNull = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

function toSummary(order: HttpTypes.StoreOrder): AccountOrderSummary {
  return {
    id: order.id,
    displayId: typeof order.display_id === "number" ? order.display_id : null,
    status: textOrNull(order.status),
    paymentStatus: textOrNull(order.payment_status),
    fulfillmentStatus: textOrNull(order.fulfillment_status),
    createdAt:
      order.created_at instanceof Date
        ? order.created_at.toISOString()
        : String(order.created_at),
    currencyCode: order.currency_code,
    total: moneyOrZero(order.total),
  };
}

export async function listOrders(
  session: CustomerSession,
): Promise<AccountOrderSummary[]> {
  try {
    const { orders } = await getMedusaClient().store.order.list(
      {
        limit: ORDER_HISTORY_LIMIT,
        order: "-created_at",
        fields: ORDER_SUMMARY_FIELDS,
      },
      customerAuthHeaders(session.token),
    );

    return orders
      .filter((order) => order.customer_id === session.customer.id)
      .map(toSummary);
  } catch (error) {
    console.warn(
      `[account] Order list failed (${(error as { status?: number } | null)?.status ?? "unknown"}).`,
    );
    return [];
  }
}

/**
 * Returns null for an unknown id, another customer's order, and a malformed id
 * alike, so the page answers one neutral 404 in every case.
 */
export async function getOrder(
  session: CustomerSession,
  orderId: string,
): Promise<AccountOrderDetail | null> {
  if (!isAccountOrderId(orderId)) return null;

  try {
    const { order } = await getMedusaClient().store.order.retrieve(
      orderId,
      { fields: ORDER_DETAIL_FIELDS },
      customerAuthHeaders(session.token),
    );

    if (order.customer_id !== session.customer.id) return null;

    const address = order.shipping_address;

    return {
      ...toSummary(order),
      email: textOrNull(order.email),
      subtotal: moneyOrZero(order.subtotal),
      taxTotal: moneyOrZero(order.tax_total),
      shippingTotal: moneyOrZero(order.shipping_total),
      items: (order.items ?? []).map((item) => ({
        id: item.id,
        title: item.product_title ?? item.title,
        variantTitle: textOrNull(item.variant_title),
        quantity: numberOrZero(item.quantity),
        unitPrice: moneyOrZero(item.unit_price),
        total: moneyOrZero(item.total),
        thumbnail: textOrNull(item.thumbnail),
        handle: textOrNull(item.product_handle),
      })),
      shippingAddress: address
        ? {
            firstName: textOrNull(address.first_name),
            lastName: textOrNull(address.last_name),
            address1: textOrNull(address.address_1),
            address2: textOrNull(address.address_2),
            city: textOrNull(address.city),
            province: textOrNull(address.province),
            postalCode: textOrNull(address.postal_code),
            countryCode: textOrNull(address.country_code),
          }
        : null,
    };
  } catch (error) {
    const status = (error as { status?: number } | null)?.status;
    if (status !== 404) {
      console.warn(`[account] Order read failed (${status ?? "unknown"}).`);
    }
    return null;
  }
}
