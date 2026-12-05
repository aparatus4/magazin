import {
  evaluateQuoteOrderClaim,
  type QuoteOrderLine,
} from "../order-claim"

/**
 * The line-item claim at `order.placed` (§8.7.3 G10, §9.7 item 2596).
 *
 * The quote is resolved through the Module Link by the subscriber; these pin
 * the second half — whether the line the customer paid for is the line the
 * quote accepted. Every case is a way the metadata could disagree with the
 * authority, including the one that would otherwise charge a model twice.
 */

const EXPECTATION = {
  quote_id: "quote_1",
  spec_revision: 3,
  unit_minor: 26_000,
}

function line(overrides: Partial<QuoteOrderLine> = {}): QuoteOrderLine {
  return {
    id: "item_1",
    // Medusa carries the major-unit amount for 26,000 bani.
    unit_price: 260,
    quantity: 2,
    metadata: { quote_id: "quote_1", accepted_spec_revision: 3 },
    ...overrides,
  }
}

describe("evaluateQuoteOrderClaim", () => {
  it("accepts the line that carries the accepted price and revision", () => {
    expect(evaluateQuoteOrderClaim(EXPECTATION, [line()])).toEqual({
      ok: true,
      line_id: "item_1",
    })
  })

  it("ignores lines that belong to something else", () => {
    const other = line({
      id: "item_2",
      unit_price: 500,
      metadata: { quote_id: "quote_other", accepted_spec_revision: 1 },
    })
    expect(evaluateQuoteOrderClaim(EXPECTATION, [line(), other])).toEqual({
      ok: true,
      line_id: "item_1",
    })
  })

  it("refuses an order with no line claiming the quote", () => {
    expect(
      evaluateQuoteOrderClaim(EXPECTATION, [
        line({ metadata: { quote_id: "quote_other" } }),
        line({ metadata: null }),
      ]),
    ).toEqual({ ok: false, code: "QUOTE_LINE_CLAIM_MISSING", line_id: null })
  })

  it("refuses two lines claiming one quote, which would charge it twice", () => {
    expect(
      evaluateQuoteOrderClaim(EXPECTATION, [line(), line({ id: "item_9" })]),
    ).toEqual({ ok: false, code: "QUOTE_LINE_CLAIM_AMBIGUOUS", line_id: null })
  })

  it("refuses a line whose price is not the accepted unit price", () => {
    expect(
      evaluateQuoteOrderClaim(EXPECTATION, [line({ unit_price: 1 })]),
    ).toEqual({ ok: false, code: "QUOTE_LINE_PRICE_MISMATCH", line_id: "item_1" })
  })

  it("refuses the price written in bani — the 100× defect", () => {
    // What the old conversion did: it stored the snapshot's 26,000 bani as a
    // 26,000.00 RON line. The claim must refuse that, not celebrate it.
    expect(
      evaluateQuoteOrderClaim(EXPECTATION, [line({ unit_price: 26_000 })]),
    ).toEqual({ ok: false, code: "QUOTE_LINE_PRICE_MISMATCH", line_id: "item_1" })
  })

  it("refuses a stale revision before it looks at the price", () => {
    expect(
      evaluateQuoteOrderClaim(EXPECTATION, [
        line({ unit_price: 260, metadata: { quote_id: "quote_1", accepted_spec_revision: 2 } }),
      ]),
    ).toEqual({
      ok: false,
      code: "QUOTE_LINE_REVISION_MISMATCH",
      line_id: "item_1",
    })
  })

  it("refuses a line that claims the quote without a revision", () => {
    expect(
      evaluateQuoteOrderClaim(EXPECTATION, [
        line({ metadata: { quote_id: "quote_1" } }),
      ]),
    ).toEqual({
      ok: false,
      code: "QUOTE_LINE_REVISION_MISMATCH",
      line_id: "item_1",
    })
  })

  it("refuses a missing price rather than treating it as zero", () => {
    expect(
      evaluateQuoteOrderClaim(EXPECTATION, [line({ unit_price: null })]),
    ).toEqual({ ok: false, code: "QUOTE_LINE_PRICE_MISMATCH", line_id: "item_1" })
  })
})
