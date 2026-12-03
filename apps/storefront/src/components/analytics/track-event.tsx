"use client";

import type { AnalyticsEvent, AnalyticPropertyValue } from "@forma/contracts/analytics";
import { useEffect } from "react";
import { trackEvent } from "@/lib/analytics/client";

/**
 * Fires one funnel event when a server-rendered page renders it.
 *
 * The event this exists for is `portrait_proof_view`: the page is a Server
 * Component and the visitor is looking at the proof the moment it mounts, so a
 * client boundary is the only place that knows. The tracker itself decides
 * whether consent allows anything to leave the page.
 *
 * Props are serialised into a single dependency so a caller passing an inline
 * object does not re-fire on every parent render.
 */
export function TrackEvent({
  name,
  data,
}: {
  name: AnalyticsEvent;
  data?: Record<string, AnalyticPropertyValue>;
}) {
  const key = data ? JSON.stringify(data) : "";

  useEffect(() => {
    const parsed = key ? (JSON.parse(key) as Record<string, AnalyticPropertyValue>) : undefined;
    trackEvent(name, parsed);
  }, [name, key]);

  return null;
}
