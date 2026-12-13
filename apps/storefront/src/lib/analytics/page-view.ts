import "server-only";

import type { AnalyticPropertyValue, AnalyticsEvent } from "@forma/contracts/analytics";
import { after, connection } from "next/server";
import { cookies, headers } from "next/headers";

import { readAnalyticsState } from "./consent";
import { claimRecentReport, recentReportKey } from "./recent";
import { sendAnalyticsEvent } from "./server";

/**
 * Page-level funnel events, reported by the server that rendered the page.
 *
 * These were first tried as a client component, which is simpler — but the shop,
 * category, collection and product bodies are streamed inside `<Suspense>`, and
 * the client components inside those segments do not mount their effects in this
 * app (measured, not assumed: the effect's marker never appears and the sort
 * control inside the same segment has no React props). A server-side report is
 * not a workaround for a bug that will heal; it is the honest place to measure
 * "we served you this list", and it cannot be skipped by a failed hydration.
 *
 * Consent still decides: without the consent cookie this returns immediately and
 * nothing is sent. `after()` keeps the POST off the response path, and a
 * prefetch render is not a visit, so it reports nothing.
 */
export async function reportPageView(input: {
  name: AnalyticsEvent;
  data?: Record<string, AnalyticPropertyValue>;
}): Promise<void> {
  try {
    // A page that reports a visit is per-visit: without this, a prerendered
    // route throws on `after()` (Next refuses a scheduler during prerender).
    await connection();

    const requestHeaders = await headers();

    // Next prefetches links with an RSC request; that render is not a visit.
    if (
      requestHeaders.get("next-router-prefetch") !== null ||
      requestHeaders.get("next-router-segment-prefetch") !== null
    ) {
      return;
    }

    const cookieHeader = (await cookies())
      .getAll()
      .map((cookie) => `${cookie.name}=${cookie.value}`)
      .join("; ");
    const state = readAnalyticsState(cookieHeader);
    if (state.consent !== "granted" || !state.id) return;

    const { name, data } = input;
    const id = state.id;
    const userAgent = requestHeaders.get("user-agent") ?? undefined;

    // One navigation is one look, even though the server renders it twice.
    if (!claimRecentReport(recentReportKey({ id, name, data }))) return;

    after(async () => {
      await sendAnalyticsEvent({ name, id, data, userAgent });
    });
  } catch {
    // Analytics is best effort: a list, a product or a checkout must render
    // even when the collector, the header store or the scheduler misbehaves.
  }
}
