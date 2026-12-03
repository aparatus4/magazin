import { validateAnalyticsEvent } from "@forma/contracts/analytics"

import type { FunnelEvent } from "./policy"

/**
 * The one place Medusa talks to Umami (§9.6 item 2341, D-42).
 *
 * Server-side events exist for the funnel steps a customer can leave the page
 * before: the deposit and balance captures, and the proof approval. They are sent
 * with the anonymous id the brief carried, so Umami joins them to the same
 * visitor's browser events.
 *
 * Three rules, all of them about not becoming a dependency:
 *
 * - **Best effort, never blocking.** `sendFunnelEvent` resolves rather than
 *   throws, with a short timeout. A collector that is down must not fail a
 *   capture or retry a Stripe webhook.
 * - **Validated before it leaves.** The shared contract's allowlist is applied a
 *   second time here, so a mapping bug cannot turn into customer text in the
 *   analytics database.
 * - **Silent when unconfigured.** No URL or website id means `disabled`, not an
 *   error: the pilot boxes run without analytics until the site is set up.
 */

const PLACEHOLDER_PATTERN =
  /(replace[_-]?me|replace[_-]?with|changeme|supersecret|example\.(?:com|org|net))/i

const WEBSITE_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const UMAMI_SEND_TIMEOUT_MS = 2_000

/**
 * The agent Medusa presents to the collector.
 *
 * Umami drops a request whose agent its bot list matches, and answers `200
 * {"beep":"boop"}` — measured against v2.20.2, where "FORMA medusa" was flagged.
 * A drop that looks like a success is the worst failure mode for a funnel, so the
 * agent is browser-shaped and names this sender. The visitor's own agent is not
 * available here: these events are emitted after a capture, often long after the
 * tab closed.
 */
export const UMAMI_USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) FORMA/1.0"

export type AnalyticsConfig = {
  /** The collector's origin, on the private network (`http://umami:3000`). */
  url: string
  websiteId: string
  /** The site hostname the events are recorded against. */
  hostname: string
}

export type AnalyticsEnv = {
  UMAMI_URL?: string | undefined
  UMAMI_WEBSITE_ID?: string | undefined
  UMAMI_HOSTNAME?: string | undefined
}

/**
 * The collector's coordinates, or null when this deployment has no analytics.
 *
 * Pure over the environment so a unit test can prove the placeholder and
 * malformed-id refusals without touching `process.env`.
 */
export function readAnalyticsConfig(
  env: AnalyticsEnv = process.env as AnalyticsEnv,
): AnalyticsConfig | null {
  const rawUrl = env.UMAMI_URL?.trim()
  const rawWebsiteId = env.UMAMI_WEBSITE_ID?.trim()
  const hostname = env.UMAMI_HOSTNAME?.trim().toLowerCase()

  if (!rawUrl || !rawWebsiteId || !hostname) return null
  if (PLACEHOLDER_PATTERN.test(rawUrl) || PLACEHOLDER_PATTERN.test(rawWebsiteId)) return null
  if (!WEBSITE_ID_PATTERN.test(rawWebsiteId)) return null

  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return null
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") return null

  return { url: url.origin, websiteId: rawWebsiteId, hostname }
}

export type FunnelSendResult = "sent" | "disabled" | "refused" | "failed"

/**
 * Sends one validated funnel event, or reports why nothing was sent.
 *
 * The return value is for the caller's log line (a code, never a body); a send
 * failure is not an exception, because every caller is a subscriber that must
 * not throw.
 */
export async function sendFunnelEvent(input: {
  /** The anonymous id from the commission; null means the visitor declined. */
  id: string | null
  funnel: FunnelEvent
  config?: AnalyticsConfig | null
}): Promise<FunnelSendResult> {
  if (!input.id) return "disabled"

  const config = input.config === undefined ? readAnalyticsConfig() : input.config
  if (!config) return "disabled"

  const verdict = validateAnalyticsEvent({
    name: input.funnel.event,
    id: input.id,
    ...(input.funnel.data ? { data: input.funnel.data } : {}),
  })
  if (!verdict.ok) return "refused"

  try {
    const response = await fetch(`${config.url}/api/send`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": UMAMI_USER_AGENT,
      },
      body: JSON.stringify({
        type: "event",
        payload: {
          website: config.websiteId,
          hostname: config.hostname,
          // A fixed root path: a commission id must never travel as a URL.
          url: "/",
          name: verdict.event.name,
          id: verdict.event.id,
          ...(verdict.event.data ? { data: verdict.event.data } : {}),
        },
      }),
      signal: AbortSignal.timeout(UMAMI_SEND_TIMEOUT_MS),
    })

    return response.ok ? "sent" : "failed"
  } catch {
    return "failed"
  }
}
