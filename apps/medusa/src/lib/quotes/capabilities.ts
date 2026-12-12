import { MedusaError } from "@medusajs/framework/utils"

import {
  QuoteCapabilitiesSchema,
  type QuoteCapabilities,
} from "@forma/contracts/quote"

/**
 * The server-owned capability document (§9.7 item 2555, D-46).
 *
 * It is configuration, not code: the studio's approved processes, materials,
 * finishes and envelopes live in `QUOTE_CAPABILITIES_JSON`, validated on every
 * read by the same strict schema the contract ships. Nothing is seeded here —
 * the first real document belongs to the pricing rules (item 2573) — and a
 * missing document refuses the quote instead of inventing a menu.
 *
 * The raw string is the cache key: a test (or a deployment) that changes the
 * document gets a fresh parse without a restart, and two processes cannot
 * disagree because each re-validates its own environment.
 */

let cached: { raw: string; document: QuoteCapabilities } | null = null

export function readQuoteCapabilities(
  source: NodeJS.ProcessEnv = process.env,
): QuoteCapabilities {
  const raw = source.QUOTE_CAPABILITIES_JSON?.trim()
  if (!raw) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "QUOTE_CAPABILITIES_NOT_CONFIGURED",
    )
  }
  if (cached?.raw === raw) return cached.document

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    // Never echo the document: it may carry future commercial rates.
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "QUOTE_CAPABILITIES_INVALID",
    )
  }

  const result = QuoteCapabilitiesSchema.safeParse(parsed)
  if (!result.success) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `QUOTE_CAPABILITIES_INVALID: ${result.error.issues
        .map((issue) => `${issue.path.join(".")} ${issue.message}`)
        .join("; ")}`,
    )
  }

  cached = { raw, document: result.data }
  return result.data
}

/** Test seam: forget the memoised document. */
export function clearQuoteCapabilitiesCache(): void {
  cached = null
}
