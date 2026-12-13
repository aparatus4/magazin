import {
  QUOTE_EMAIL_MOMENTS,
  QUOTE_EMAIL_TEMPLATES,
  QUOTE_EXPIRING_WINDOW_HOURS,
  buildQuoteAccountUrl,
  quoteNotificationKey,
  readStorefrontOrigin,
} from "../notifications/policy"
import {
  QUOTE_RETENTION_POLICY,
  isQuoteRetentionApproved,
  quoteRetentionCutoffs,
} from "../retention"

/**
 * The decisions behind the quote lifecycle sweep and its emails (§9.7 item
 * 2578), pinned without a database, an event bus or a sender.
 */

describe("quote notification policy", () => {
  it("has one template per moment and no duplicate names", () => {
    const names = QUOTE_EMAIL_MOMENTS.map((moment) => QUOTE_EMAIL_TEMPLATES[moment])
    expect(new Set(names).size).toBe(QUOTE_EMAIL_MOMENTS.length)
  })

  it("keys a send by quote, moment and revision", () => {
    expect(
      quoteNotificationKey({
        quote_id: "01J9QUOTE0000000000000001",
        moment: "expiring",
        revision: 7,
      }),
    ).toBe("01J9QUOTE0000000000000001:expiring:7")
  })

  it("takes the first bare storefront origin and refuses anything else", () => {
    expect(readStorefrontOrigin("https://shop.forma.test,https://admin.forma.test")).toBe(
      "https://shop.forma.test",
    )
    expect(readStorefrontOrigin("*")).toBeNull()
    expect(readStorefrontOrigin("https://shop.forma.test/app")).toBeNull()
    expect(readStorefrontOrigin(undefined)).toBeNull()
  })

  it("links to the authenticated account root, never a quote id", () => {
    expect(buildQuoteAccountUrl("https://forma.test/")).toBe(
      "https://forma.test/ro/account",
    )
  })

  it("warns three days ahead", () => {
    expect(QUOTE_EXPIRING_WINDOW_HOURS).toBe(72)
  })
})

describe("quote retention policy", () => {
  it("is off unless the deployment says exactly true", () => {
    expect(isQuoteRetentionApproved({})).toBe(false)
    expect(isQuoteRetentionApproved({ QUOTE_RETENTION_APPROVED: "" })).toBe(false)
    expect(isQuoteRetentionApproved({ QUOTE_RETENTION_APPROVED: "TRUE" })).toBe(false)
    expect(isQuoteRetentionApproved({ QUOTE_RETENTION_APPROVED: "true" })).toBe(true)
  })

  it("uses the K-table cutoffs", () => {
    const now = new Date("2026-12-03T12:00:00.000Z")
    const { rejected_before, converted_before } = quoteRetentionCutoffs(now)

    expect(now.getTime() - rejected_before.getTime()).toBe(
      QUOTE_RETENTION_POLICY.rejected_days * 86_400_000,
    )
    expect(now.getUTCFullYear() - converted_before.getUTCFullYear()).toBe(2)
    expect(now.getUTCMonth()).toBe(converted_before.getUTCMonth())
  })
})
