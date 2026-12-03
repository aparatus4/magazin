/**
 * A one-minute memory of what this process has already reported.
 *
 * The server renders a route more than once for a single navigation — measured
 * in this app: two renders, byte-identical request headers, ~250 ms apart, and
 * one `view_item_list` each. The browser never asked twice, so the second render
 * is an implementation detail, not a second visitor, and a funnel that counted it
 * would over-report the top of the funnel by 2×.
 *
 * The window is deliberately short: a genuine reload a minute later *is* another
 * look at the list and should count. The map is bounded so a long-lived process
 * cannot grow it without limit.
 */

export const RECENT_REPORT_WINDOW_MS = 60_000;
const RECENT_REPORT_MAX_ENTRIES = 5_000;

const reportedAt = new Map<string, number>();

/** The identity of a report: one visitor, one event, one set of properties. */
export function recentReportKey(input: {
  id: string;
  name: string;
  data?: Record<string, unknown>;
}): string {
  const data = input.data
    ? Object.keys(input.data)
        .sort()
        .map((key) => `${key}=${String(input.data?.[key])}`)
        .join(",")
    : "";
  return `${input.id}:${input.name}:${data}`;
}

/** True when this report is new within the window, and records it. */
export function claimRecentReport(key: string, now: number = Date.now()): boolean {
  if (reportedAt.size >= RECENT_REPORT_MAX_ENTRIES) {
    for (const [held, at] of reportedAt) {
      if (now - at >= RECENT_REPORT_WINDOW_MS) reportedAt.delete(held);
    }
    // Still full of live entries: drop the oldest rather than grow unbounded.
    if (reportedAt.size >= RECENT_REPORT_MAX_ENTRIES) {
      const oldest = reportedAt.keys().next().value;
      if (oldest !== undefined) reportedAt.delete(oldest);
    }
  }

  const previous = reportedAt.get(key);
  if (previous !== undefined && now - previous < RECENT_REPORT_WINDOW_MS) return false;

  reportedAt.set(key, now);
  return true;
}

/** Test hook: forget every recorded report. */
export function resetRecentReports(): void {
  reportedAt.clear();
}
