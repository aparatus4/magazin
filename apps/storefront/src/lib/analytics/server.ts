import "server-only";

import {
  type AnalyticPropertyValue,
  type AnalyticsEvent,
  validateAnalyticsEvent,
} from "@forma/contracts/analytics";
import { getAnalyticsConfig } from "@/lib/env";

/**
 * The storefront's one way to send a funnel event server-side.
 *
 * Two callers need it: the beacon route (forwarding what the browser validated)
 * and the Server Actions that know a mutation succeeded — `add_to_cart` is
 * emitted by the action, not by the page, because the action redirects and the
 * only place that knows the line item was added is the server. Medusa keeps its
 * own copy of this envelope for the payment and order events, because that
 * package ships as its own image.
 *
 * Rules, same as everywhere: validated against the shared allowlist before it
 * leaves, `url` pinned to `/` so no path can carry an id or a search term, a
 * short timeout, and a return value instead of a throw — analytics must never
 * fail a cart, a checkout or a page.
 */

const COLLECTOR_TIMEOUT_MS = 2_000;

/**
 * The agent presented when the request has no browser agent of its own.
 *
 * Umami answers `200 {"beep":"boop"}` and drops the event when its bot list
 * matches the agent (`isbot` flags "3D Print Studio …"), so this is browser-shaped on
 * purpose. The beacon route passes the visitor's real agent instead.
 */
export const FALLBACK_ANALYTICS_USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) 3D Print Studio/1.0";

export type AnalyticsSendResult = "sent" | "disabled" | "refused" | "failed";

export async function sendAnalyticsEvent(input: {
  name: AnalyticsEvent;
  /** The anonymous id, or null when the visitor has not consented. */
  id: string | null;
  data?: Record<string, AnalyticPropertyValue>;
  /** Forwarded from the browser request when there is one. */
  userAgent?: string;
}): Promise<AnalyticsSendResult> {
  if (!input.id) return "disabled";

  const config = getAnalyticsConfig();
  if (!config) return "disabled";

  const verdict = validateAnalyticsEvent({
    name: input.name,
    id: input.id,
    ...(input.data ? { data: input.data } : {}),
  });
  if (!verdict.ok) return "refused";

  const agent = (input.userAgent ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 300);

  try {
    const response = await fetch(`${config.url}/api/send`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": agent.length > 0 ? agent : FALLBACK_ANALYTICS_USER_AGENT,
      },
      body: JSON.stringify({
        type: "event",
        payload: {
          website: config.websiteId,
          hostname: config.hostname,
          // Never a real path: product handles are fine, but a commission id or
          // a search term in a URL is not, and `/` is all the funnel needs.
          url: "/",
          name: verdict.event.name,
          id: verdict.event.id,
          ...(verdict.event.data ? { data: verdict.event.data } : {}),
        },
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(COLLECTOR_TIMEOUT_MS),
    });

    return response.ok ? "sent" : "failed";
  } catch {
    return "failed";
  }
}
