import { Redis } from "ioredis"

import { PURCHASE_LEDGER_TTL_SECONDS, purchaseLedgerKeyFor } from "./purchase-policy"

/**
 * Once-only ledger for the server-verified `purchase` event (§9.5).
 *
 * A cart completes once, but Medusa's event bus is at-least-once and a
 * redelivered `order.placed` would otherwise count the same revenue twice. The
 * key is the order id — the dedupe value §9.5 names — and Redis is the only
 * shared store this process already has.
 *
 * Failure policy: if Redis cannot answer, the caller is told `unavailable` and
 * sends anyway. A duplicate purchase is visible and correctable in the analytics
 * tool; a silently missing order is not.
 */

let client: Redis | null = null
let attempted = false

function redisClient(): Redis | null {
  if (attempted) return client
  attempted = true

  const url = process.env.REDIS_URL?.trim()
  if (!url) return null

  client = new Redis(url, {
    // Autoprefix on the shared workflow Redis: never collide with Medusa's keys.
    keyPrefix: "forma:analytics:",
    connectTimeout: 2_000,
    commandTimeout: 2_000,
    maxRetriesPerRequest: 1,
    lazyConnect: false,
  })
  client.on("error", () => {
    // ioredis emits without a listener crashing the process; the ledger's
    // caller already treats an unavailable store as "send anyway".
  })

  return client
}

export type PurchaseClaim = "claimed" | "replayed" | "unavailable"

export async function claimPurchase(orderId: string): Promise<PurchaseClaim> {
  const redis = redisClient()
  if (!redis) return "unavailable"

  try {
    const result = await redis.set(
      purchaseLedgerKeyFor(orderId),
      "1",
      "EX",
      PURCHASE_LEDGER_TTL_SECONDS,
      "NX",
    )
    return result === "OK" ? "claimed" : "replayed"
  } catch {
    return "unavailable"
  }
}
