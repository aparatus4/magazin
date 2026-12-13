import { z } from "zod"

/**
 * The Portrait Studio funnel's analytics contract (§9.6 item 2341, D-42).
 *
 * One definition, imported by the storefront (browser beacon, same-origin route,
 * Server Action) and by Medusa (the server-side payment events). Everything here
 * is pure: no `server-only`, no `process.env`, no clock, so a Client Component,
 * a route handler, a subscriber and `node --test` all share it.
 *
 * Two rules are structural, not stylistic:
 *
 * 1. **The event names are a closed set.** Umami accepts any string, so an
 *    unvalidated caller could invent `portrait_photo_1234.jpg` and put a
 *    filename in the funnel. `ANALYTICS_EVENTS` is the whole list.
 * 2. **Properties are allowlisted per event.** The brief carries a free-text
 *    gift note, the upload carries a filename and a signed URL passes through
 *    the commission page; none of that may reach the collector. A property that
 *    is not named below is refused, not stripped — a caller that tries to attach
 *    a note is a bug this contract should fail loudly, and the storefront route
 *    answers it as a 400 instead of quietly dropping it.
 */

export const ANALYTICS_EVENTS = [
  // Portrait Studio (§9.6 item 2341).
  "portrait_start",
  "portrait_photo_upload",
  "portrait_proof_view",
  "portrait_proof_approved",
  "portrait_deposit",
  "portrait_balance_paid",
  // The shop funnel (§9.5 "consent-gated analytics", §6.7).
  "view_item_list",
  "view_item",
  "add_to_cart",
  "begin_checkout",
  "purchase",
  // Search: a term is free text and never leaves the site, so these carry a
  // count and nothing else.
  "search",
  "search_no_results",
] as const

export type AnalyticsEvent = (typeof ANALYTICS_EVENTS)[number]

export const AnalyticsEventNameSchema = z.enum(ANALYTICS_EVENTS)

/**
 * The browser's anonymous distinct id (D-42): 32 lowercase hex characters, a
 * bare random value — never a prefixed UUID, never a customer id.
 *
 * It is minted only after the visitor grants analytics consent, lives in a
 * first-party cookie, and is cleared when consent is withdrawn. Medusa carries
 * the same value on the commission so a server-side payment event joins the same
 * visitor's funnel instead of splitting it.
 */
export const ANONYMOUS_ANALYTICS_ID_PATTERN = /^[0-9a-f]{32}$/
/** Umami documents `payload.id` as a short string; ours is 32 characters. */
export const ANONYMOUS_ANALYTICS_ID_MAX_LENGTH = 50

/**
 * What each event may say about itself.
 *
 * `portrait_start` may size the funnel by the brief's own option keys (they are
 * public catalogue vocabulary, not customer text). The payment events carry no
 * identifier at all: §9.5 forbids payment identifiers in analytics, and the
 * once-only guarantee lives where the claim does (`already_claimed`), so nothing
 * is lost by omitting it. `purchase` carries the order id because §9.5 names it
 * as the dedupe key.
 */
export const ANALYTICS_EVENT_PROPERTIES: Record<AnalyticsEvent, readonly string[]> = {
  portrait_start: ["subject_type", "style_key", "size_key", "finish_key", "plinth_key"],
  portrait_photo_upload: ["photo_count"],
  portrait_proof_view: ["proof_revision"],
  portrait_proof_approved: ["proof_revision"],
  portrait_deposit: [],
  portrait_balance_paid: [],
  // The list's own handle is public catalogue vocabulary; a count sizes it.
  view_item_list: ["list_type", "list_handle", "item_count"],
  view_item: ["product_handle"],
  add_to_cart: ["product_handle", "quantity"],
  begin_checkout: ["item_count"],
  purchase: ["order_id"],
  search: ["result_count"],
  search_no_results: ["result_count"],
}

/**
 * The funnels the bootstrap script creates, in step order.
 *
 * Defined here rather than in the script so a new event cannot be added to the
 * contract and forgotten in the reports: `umami:bootstrap` reads this list.
 */
export const ANALYTICS_FUNNELS = [
  {
    name: "Portrait Studio",
    description: "Brief -> photos -> proof -> deposit -> approval -> balance",
    steps: [
      "portrait_start",
      "portrait_photo_upload",
      "portrait_proof_view",
      "portrait_deposit",
      "portrait_proof_approved",
      "portrait_balance_paid",
    ],
  },
  {
    name: "Shop",
    description: "Product -> bag -> checkout -> purchase",
    steps: ["view_item", "add_to_cart", "begin_checkout", "purchase"],
  },
] as const satisfies readonly {
  name: string
  description: string
  steps: readonly AnalyticsEvent[]
}[]

/** Bounded so one event cannot become a data dump. */
export const ANALYTICS_MAX_PROPERTIES = 5
export const ANALYTICS_MAX_PROPERTY_KEY_LENGTH = 32
export const ANALYTICS_MAX_PROPERTY_STRING_LENGTH = 64
const ANALYTICS_MAX_PROPERTY_NUMBER = 1_000_000

/**
 * A property value is a short token or a small integer. No objects, no arrays,
 * no free text: a string is a slug-shaped value and a number is a counter.
 */
export const AnalyticPropertyValueSchema = z.union([
  z
    .string()
    .min(1)
    .max(ANALYTICS_MAX_PROPERTY_STRING_LENGTH)
    .regex(/^[A-Za-z0-9_-]+$/),
  z.number().int().min(0).max(ANALYTICS_MAX_PROPERTY_NUMBER),
  z.boolean(),
])

export type AnalyticPropertyValue = z.infer<typeof AnalyticPropertyValueSchema>

/** What the browser POSTs to `/api/analytics/events` and what Medusa sends on. */
export const AnalyticsEventSchema = z
  .object({
    name: AnalyticsEventNameSchema,
    id: z.string().regex(ANONYMOUS_ANALYTICS_ID_PATTERN),
    data: z
      .record(
        z.string().max(ANALYTICS_MAX_PROPERTY_KEY_LENGTH),
        AnalyticPropertyValueSchema,
      )
      .optional(),
  })
  .strict()

export type AnalyticsEventPayload = z.infer<typeof AnalyticsEventSchema>

export type AnalyticsEventVerdict =
  | { ok: true; event: AnalyticsEventPayload }
  | {
      ok: false
      reason:
        | "unknown_event"
        | "bad_id"
        | "shape"
        | "property_not_allowed"
        | "too_many_properties"
    }

/**
 * Validate one funnel event against the allowlist.
 *
 * The per-event property rule is checked here rather than in a Zod refinement so
 * the refusal names the offending key and the caller can answer a precise 400 —
 * and so the same function can guard the browser, the route and Medusa.
 */
export function validateAnalyticsEvent(input: unknown): AnalyticsEventVerdict {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, reason: "shape" }
  }

  const candidate = input as Record<string, unknown>
  const name = candidate.name
  if (typeof name !== "string" || !(ANALYTICS_EVENTS as readonly string[]).includes(name)) {
    return { ok: false, reason: "unknown_event" }
  }

  if (
    typeof candidate.id !== "string" ||
    candidate.id.length > ANONYMOUS_ANALYTICS_ID_MAX_LENGTH ||
    !ANONYMOUS_ANALYTICS_ID_PATTERN.test(candidate.id)
  ) {
    return { ok: false, reason: "bad_id" }
  }

  const data = candidate.data
  if (data !== undefined) {
    if (typeof data !== "object" || data === null || Array.isArray(data)) {
      return { ok: false, reason: "shape" }
    }
    const allowlist = ANALYTICS_EVENT_PROPERTIES[name as AnalyticsEvent]
    const keys = Object.keys(data)
    if (keys.length > ANALYTICS_MAX_PROPERTIES) {
      return { ok: false, reason: "too_many_properties" }
    }
    for (const key of keys) {
      if (!allowlist.includes(key)) return { ok: false, reason: "property_not_allowed" }
      const parsed = AnalyticPropertyValueSchema.safeParse(
        (data as Record<string, unknown>)[key],
      )
      if (!parsed.success) return { ok: false, reason: "shape" }
    }
  }

  const parsed = AnalyticsEventSchema.safeParse(candidate)
  if (!parsed.success) return { ok: false, reason: "shape" }
  return { ok: true, event: parsed.data }
}

/**
 * The session-dedupe key for one event.
 *
 * A funnel counts arrivals, so the same step must not be reported twice when a
 * page remounts or an event source retries. The subject is the identity the step
 * is about: an order for a purchase, a proof revision for a proof, the product
 * for a product step, the list for a listing. Two events with different subjects
 * are genuinely different steps, and an event with no subject is once per
 * session.
 */
export function analyticsDedupeKey(event: AnalyticsEventPayload): string {
  const data = event.data ?? {}
  const subject =
    typeof data.order_id === "string"
      ? data.order_id
      : typeof data.proof_revision === "number"
        ? String(data.proof_revision)
        : typeof data.product_handle === "string"
          ? data.product_handle
          : typeof data.list_handle === "string"
            ? data.list_handle
            : ""
  return `${event.name}:${subject}`
}
