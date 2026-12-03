import { validateAnalyticsEvent } from "@forma/contracts/analytics";
import { getAnalyticsConfig } from "@/lib/env";
import { MutationRejectedError } from "@/lib/security/policy";
import { guardMutation } from "@/lib/security/request";

/**
 * The storefront's own analytics beacon endpoint (§9.6 item 2341, D-42).
 *
 * The browser never talks to the collector: it posts one allowlisted event here,
 * and this route validates it a second time and forwards it to Umami over the
 * private network. That keeps three things true at once —
 *
 * 1. **Nothing is collected without consent.** The tracker attaches an id only
 *    when the visitor granted analytics, and this route refuses an id-less or
 *    malformed body, so a hand-crafted request cannot attribute anything.
 * 2. **The funnel cannot carry customer content.** The allowlist is the shared
 *    contract; the page URL, filename, gift note and amounts are all outside it,
 *    and an unknown property is a `400`, not a silently dropped field.
 * 3. **The collector is not a public origin.** It exposes `/api/send` on the
 *    compose network only, so there is no third-party host, no CORS surface and
 *    no tracker for a content blocker to learn.
 *
 * A dropped beacon is not an error the shopper sees: failures after validation
 * answer `202` with no body, and only a malformed request is a `400`.
 */

const MAX_BODY_BYTES = 2_048;
const COLLECTOR_TIMEOUT_MS = 2_000;

const noContent = (status: number, marker: string): Response =>
  new Response(null, { status, headers: { "cache-control": "no-store", "x-analytics": marker } });

interface CollectorPayload {
  type: "event";
  payload: {
    website: string;
    hostname: string;
    url: string;
    name: string;
    id: string;
    data?: Record<string, unknown>;
  };
}

export async function POST(request: Request): Promise<Response> {
  // Same origin, same per-address budget as every other mutation. A rejected
  // origin is not retried by a browser, so the tracker's silence is expected.
  try {
    await guardMutation("analytics:event");
  } catch (error) {
    const code = error instanceof MutationRejectedError ? error.code : "rejected";
    return noContent(code === "rate_limited" ? 429 : 403, code);
  }

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    return noContent(413, "too-large");
  }

  let raw: string;
  try {
    raw = await request.text();
  } catch {
    return noContent(400, "unreadable");
  }
  if (raw.length === 0 || raw.length > MAX_BODY_BYTES) {
    return noContent(raw.length === 0 ? 400 : 413, raw.length === 0 ? "empty" : "too-large");
  }

  let body: unknown;
  try {
    body = JSON.parse(raw) as unknown;
  } catch {
    return noContent(400, "malformed");
  }

  const verdict = validateAnalyticsEvent(body);
  if (!verdict.ok) {
    // The reason only: the body is never logged, because a rejected body is
    // exactly where customer content would be sitting.
    console.warn(`[analytics] Beacon refused (${verdict.reason}).`);
    return noContent(400, verdict.reason);
  }

  const config = getAnalyticsConfig();
  if (!config) return noContent(202, "off");

  const payload: CollectorPayload = {
    type: "event",
    payload: {
      website: config.websiteId,
      hostname: config.hostname,
      // A fixed root path, never `request.url`: a commission id in the path
      // would travel with every beacon.
      url: "/",
      name: verdict.event.name,
      id: verdict.event.id,
      ...(verdict.event.data ? { data: verdict.event.data } : {}),
    },
  };

  try {
    const response = await fetch(`${config.url}/api/send`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        // Umami records a device class from the agent; the honest value for a
        // server-forwarded beacon is that it is not a browser.
        "user-agent": "FORMA storefront beacon",
      },
      body: JSON.stringify(payload),
      cache: "no-store",
      signal: AbortSignal.timeout(COLLECTOR_TIMEOUT_MS),
    });

    if (!response.ok) {
      // A collector that is down or misconfigured must not fail the page.
      console.warn(`[analytics] Collector answered ${response.status}.`);
      return noContent(202, "collector-error");
    }
  } catch (error) {
    console.warn(
      `[analytics] Collector unreachable: ${error instanceof Error ? error.name : "unknown"}.`,
    );
    return noContent(202, "collector-unreachable");
  }

  return noContent(204, "sent");
}
