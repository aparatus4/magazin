/**
 * Stable identity of the hidden, non-merchandised custom-print line item
 * (§9.7 item 2575, the commission-charge precedent).
 *
 * Three facts keep it safe and are asserted by the seed/verify pair:
 *
 * - It is **published**: Medusa refuses `addToCart` for an unpublished product.
 * - It is **not** in the FORMA Storefront channel: the Store API lists every
 *   published product in the publishable key's channel, so a service product
 *   there would change the catalogue counts every verifier asserts.
 * - Its listed price is a floor, never the quote amount: a customer who adds
 *   the variant directly pays 50.00 RON instead of nothing, while the quote
 *   workflow sets the real, server-computed `unit_price` per line item.
 */
export const QUOTE_SALES_CHANNEL_NAME = "FORMA Quotes"
export const CUSTOM_PRINT_PRODUCT_HANDLE = "custom-print"
export const CUSTOM_PRINT_VARIANT_SKU = "FORMA-CUSTOM-PRINT"
export const CUSTOM_PRINT_MINIMUM_MINOR = 5000
