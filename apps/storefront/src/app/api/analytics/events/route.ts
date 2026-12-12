import { validateAnalyticsEvent } from "@forma/contracts/analytics";
import { sendAnalyticsEvent } from "@/lib/analytics/server";
import { MutationRejectedError } from "@/lib/security/policy";
import { guardMutation } from "@/lib/security/request";

/**
 * The storefront's own analytics beacon endpoint (§9.5, §9.6 item 2341, D-42).
 *
 * The browser never talks to the collector: it posts one allowlisted event here,
 * and this route validates it a second time and forwards it through
 * `sendAnalyticsEvent` over the private network. That keeps three things true at
 * once —
 *
 * 1. **Nothing is collected without consent.** The tracker attaches an id only
 *    when the visitor granted analytics, and this route refuses an id-less or
 *    malformed body, so a hand-crafted request cannot attribute anything.
 * 2. **The funnel cannot carry customer content.** The allowlist is the shared
 *    contract; the page URL, search term, filename, gift note and amounts are all
 *    outside it, and an unknown property is a `400`, not a dropped field.
 * 3. **The collector is not a public origin.** It exposes `/api/send` on the
 *    compose network only, so there is no third-party host, no CORS surface and
 *    no tracker for a content blocker to learn.
 *
 * A dropped beacon is not an error the shopper sees: failures after validation
 * answer `202` with no body, and only a malformed request is a `400`.
 */

const MAX_BODY_BYTES = 2_048;

const noContent = (status: number, marker: string): Response =>
  new Response(null, { status, headers: { "cache-control": "no-store", "x-analytics": marker } });

/**
 * The visitor's own agent, bounded — the honest value, and the one that keeps
 * Umami's device class right. (Umami drops an event whose agent it reads as a
 * bot; `sendAnalyticsEvent` supplies a browser-shaped fallback when this is
 * empty.)
 */
function forwardedUserAgent(request: Request): string {
  const raw = request.headers.get("user-agent") ?? "";
  return raw.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 300);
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

  const result = await sendAnalyticsEvent({
    name: verdict.event.name,
    id: verdict.event.id,
    ...(verdict.event.data ? { data: verdict.event.data } : {}),
    userAgent: forwardedUserAgent(request),
  });

  if (result === "sent") return noContent(204, "sent");
  if (result === "refused") return noContent(400, "refused");
  if (result === "disabled") return noContent(202, "off");
  return noContent(202, "collector-error");
}
