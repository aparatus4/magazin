import {
  COMMISSION_PAYMENT_CAPTURED_EVENT,
  funnelEventForCapture,
  funnelEventForStatusChange,
} from "../policy"
import {
  PURCHASE_LEDGER_TTL_SECONDS,
  decidePurchase,
  purchaseLedgerKeyFor,
} from "../purchase-policy"
import { readAnalyticsConfig, sendFunnelEvent } from "../umami"

/**
 * The server half of the portrait funnel (§9.6 item 2341, D-42).
 *
 * Three properties are pinned here, because each of them is a way the funnel
 * could quietly become wrong:
 *
 * - a replayed capture is not a second payment;
 * - the deposit is reported once, from the capture, and not again from the
 *   `deposit_pending > sculpting` transition (which the same capture triggers);
 * - the body that leaves Medusa carries the allowlisted event and nothing else,
 *   and an unconfigured or placeholder collector sends nothing at all.
 */

const ID = "0123456789abcdef0123456789abcdef"

describe("funnelEventForCapture", () => {
  test("reports the deposit and the balance from the first claim, with no property", () => {
    expect(funnelEventForCapture({ purpose: "deposit", first_claim: true })).toEqual({
      event: "portrait_deposit",
    })
    expect(funnelEventForCapture({ purpose: "balance", first_claim: true })).toEqual({
      event: "portrait_balance_paid",
    })
  })

  test("a replayed claim is not a second payment", () => {
    expect(funnelEventForCapture({ purpose: "deposit", first_claim: false })).toBeNull()
  })
})

describe("funnelEventForStatusChange", () => {
  test("approval is reported with the revision that was approved", () => {
    expect(
      funnelEventForStatusChange({
        from_status: "proof_sent",
        to_status: "approved",
        proof_revision: 3,
      }),
    ).toEqual({ event: "portrait_proof_approved", data: { proof_revision: 3 } })
  })

  test("a revision-less approval still counts, with no properties", () => {
    expect(
      funnelEventForStatusChange({
        from_status: "proof_sent",
        to_status: "approved",
        proof_revision: 0,
      }),
    ).toEqual({ event: "portrait_proof_approved" })
  })

  test("the deposit transition is silent here — the capture owns that step", () => {
    expect(
      funnelEventForStatusChange({
        from_status: "deposit_pending",
        to_status: "sculpting",
        proof_revision: 0,
      }),
    ).toBeNull()
  })

  test("staff and internal edges are not funnel steps", () => {
    for (const [from_status, to_status] of [
      ["brief_received", "review"],
      ["review", "quote_sent"],
      ["sculpting", "proof_sent"],
      ["proof_sent", "changes_requested"],
      ["approved", "printing"],
      ["printing", "finishing"],
      ["balance_pending", "shipped"],
    ] as const) {
      expect(funnelEventForStatusChange({ from_status, to_status, proof_revision: 1 })).toBeNull()
    }
  })
})

describe("readAnalyticsConfig", () => {
  const websiteId = "0f5c1c0e-8a1b-4f6b-9f2a-1d2e3f4a5b6c"

  test("reads a complete configuration and normalises the origin", () => {
    expect(
      readAnalyticsConfig({
        UMAMI_URL: "http://umami:3000/",
        UMAMI_WEBSITE_ID: websiteId,
        UMAMI_HOSTNAME: "WWW.Forma.Example",
      }),
    ).toEqual({ url: "http://umami:3000", websiteId, hostname: "www.forma.example" })
  })

  test("is off rather than broken when anything is missing", () => {
    expect(readAnalyticsConfig({})).toBeNull()
    expect(readAnalyticsConfig({ UMAMI_URL: "http://umami:3000" })).toBeNull()
    expect(
      readAnalyticsConfig({ UMAMI_URL: "http://umami:3000", UMAMI_WEBSITE_ID: websiteId }),
    ).toBeNull()
  })

  test("refuses placeholders, malformed ids and URLs with a path", () => {
    const base = { UMAMI_WEBSITE_ID: websiteId, UMAMI_HOSTNAME: "www.forma.example" }
    expect(readAnalyticsConfig({ ...base, UMAMI_URL: "http://replace_me.example" })).toBeNull()
    expect(readAnalyticsConfig({ ...base, UMAMI_URL: "http://umami:3000/api" })).toBeNull()
    expect(readAnalyticsConfig({ ...base, UMAMI_URL: "ftp://umami:3000" })).toBeNull()
    expect(
      readAnalyticsConfig({
        UMAMI_URL: "http://umami:3000",
        UMAMI_WEBSITE_ID: "not-a-uuid",
        UMAMI_HOSTNAME: "www.forma.example",
      }),
    ).toBeNull()
  })
})

describe("sendFunnelEvent", () => {
  const config = {
    url: "http://umami:3000",
    websiteId: "0f5c1c0e-8a1b-4f6b-9f2a-1d2e3f4a5b6c",
    hostname: "www.forma.example",
  }
  const originalFetch = global.fetch

  afterEach(() => {
    global.fetch = originalFetch
  })

  test("sends exactly the allowlisted event and a fixed root url", async () => {
    const calls: { url: string; init: RequestInit }[] = []
    global.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init })
      return new Response(null, { status: 200 })
    }) as unknown as typeof fetch

    const result = await sendFunnelEvent({
      id: ID,
      funnel: { event: "portrait_deposit" },
      config,
    })

    expect(result).toBe("sent")
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe("http://umami:3000/api/send")
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      type: "event",
      payload: {
        website: config.websiteId,
        hostname: config.hostname,
        url: "/",
        name: "portrait_deposit",
        id: ID,
      },
    })
  })

  test("sends nothing without consent or without a collector", async () => {
    const spy = jest.fn()
    global.fetch = spy as unknown as typeof fetch

    expect(
      await sendFunnelEvent({ id: null, funnel: { event: "portrait_deposit" }, config }),
    ).toBe("disabled")
    expect(await sendFunnelEvent({ id: ID, funnel: { event: "portrait_deposit" }, config: null })).toBe(
      "disabled",
    )
    expect(spy).not.toHaveBeenCalled()
  })

  test("refuses a property outside the allowlist instead of sending it", async () => {
    const spy = jest.fn()
    global.fetch = spy as unknown as typeof fetch

    const result = await sendFunnelEvent({
      id: ID,
      funnel: {
        event: "portrait_deposit",
        // A mapping bug, not a caller: it must be refused, never forwarded.
        data: { gift_note: "for mother" } as never,
      },
      config,
    })

    expect(result).toBe("refused")
    expect(spy).not.toHaveBeenCalled()
  })

  test("a failing collector resolves rather than throwing", async () => {
    global.fetch = (async () => {
      throw new Error("ECONNREFUSED")
    }) as unknown as typeof fetch

    await expect(
      sendFunnelEvent({ id: ID, funnel: { event: "portrait_proof_approved" }, config }),
    ).resolves.toBe("failed")
  })

  test("the event name constant is the one the workflow emits", () => {
    expect(COMMISSION_PAYMENT_CAPTURED_EVENT).toBe("commission.payment_captured")
  })
})

describe("decidePurchase", () => {
  const analyticsId = "0123456789abcdef0123456789abcdef"

  test("reports a consented shop order with the order id", () => {
    expect(decidePurchase({ orderId: "order_01HABC", metadata: { analytics_id: analyticsId } })).toEqual({
      send: true,
      orderId: "order_01HABC",
      analyticsId,
    })
  })

  test("never counts a commission-charge cart as a shop purchase", () => {
    expect(
      decidePurchase({
        orderId: "order_01HABC",
        metadata: { commission_id: "01M8SZEM", analytics_id: analyticsId },
      }),
    ).toEqual({ send: false, reason: "internal-charge" })
  })

  test("sends nothing without a consenting visitor", () => {
    for (const metadata of [null, undefined, {}, { analytics_id: "not-an-id" }, "x", []]) {
      expect(decidePurchase({ orderId: "order_01HABC", metadata })).toEqual({
        send: false,
        reason: "no-consent",
      })
    }
  })

  test("refuses an id that is not an order id", () => {
    expect(decidePurchase({ orderId: "", metadata: { analytics_id: analyticsId } })).toEqual({
      send: false,
      reason: "not-an-order",
    })
    expect(decidePurchase({ orderId: 42, metadata: { analytics_id: analyticsId } })).toEqual({
      send: false,
      reason: "not-an-order",
    })
  })

  test("the ledger key is namespaced and bounded", () => {
    expect(purchaseLedgerKeyFor("order_01HABC")).toBe("purchase:order_01HABC")
    expect(PURCHASE_LEDGER_TTL_SECONDS).toBe(30 * 24 * 60 * 60)
  })
})
