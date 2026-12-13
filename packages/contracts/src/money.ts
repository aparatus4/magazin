/**
 * The RON unit boundary (PLAN.md §11 D-73).
 *
 * FORMA speaks **bani**: every money field in `@forma/contracts`, every custom
 * module row (`unit_minor`, `total_minor`, `amount_minor`) and every pricing
 * snapshot is an integer count of the currency's smallest unit.
 *
 * Medusa speaks **major units**: a cart, an order, a payment and a payment
 * collection all carry `111.00` for 111 RON, because the region's currency has
 * `decimal_digits = 2` and Medusa's arithmetic is decimal, not integer.
 *
 * Stripe speaks bani again (its `amount` is always the minor unit).
 *
 * Writing a snapshot value straight into `addToCartWorkflow({ unit_price })`
 * therefore charged 100× the accepted price — a quote accepted at 111.00 RON
 * reached Stripe as `amount: 860000` for an 8600.00 RON cart. These two
 * functions are the only place the boundary may be crossed; a `/100` or
 * `* 100` anywhere else is the defect this module exists to prevent.
 */

/** `currency.decimal_digits` for the RON region in this deployment. */
export const RON_DECIMAL_DIGITS = 2

/** How many bani make one leu. */
export const MINOR_PER_MAJOR = 10 ** RON_DECIMAL_DIGITS

/**
 * A FORMA amount (integer bani) as the major-unit decimal Medusa stores.
 *
 * Refuses a non-integer: a fractional ban is a pricing-engine bug that must
 * surface where it is written, not become a silently rounded charge.
 */
export function toMedusaAmount(minor: number): number {
  if (!Number.isFinite(minor) || !Number.isInteger(minor)) {
    throw new TypeError(
      `toMedusaAmount: ${String(minor)} is not an integer number of bani`,
    )
  }
  return minor / MINOR_PER_MAJOR
}

/**
 * A Medusa amount (major units) as integer bani.
 *
 * The value arrives as a number, a numeric string, or Medusa's `BigNumber`
 * wrapper depending on the read path (the query graph returns BigNumber for
 * money columns, the Store API returns numbers), so it is coerced rather than
 * trusted. Rounded to the nearest ban: Medusa stores tax-inclusive splits as
 * decimals (a 75,500 bani line at 21 % VAT has a 62,396.694… bani net
 * subtotal), so the read side is allowed to be fractional while the domain
 * stays integral.
 */
export function fromMedusaAmount(major: unknown): number {
  if (major === null || major === undefined) {
    throw new TypeError(`fromMedusaAmount: ${String(major)} is not an amount`)
  }
  const value = typeof major === "number" ? major : Number(major)
  if (!Number.isFinite(value)) {
    throw new TypeError(
      `fromMedusaAmount: ${String(major)} is not a finite amount`,
    )
  }
  return Math.round(value * MINOR_PER_MAJOR)
}
