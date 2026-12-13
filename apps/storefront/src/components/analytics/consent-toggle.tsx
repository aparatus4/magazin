"use client";

import { useState, useSyncExternalStore } from "react";
import { withdrawAnalyticsConsentAction } from "@/app/[locale]/(store)/actions/commissions";
import {
  currentAnalyticsState,
  denyAnalyticsConsent,
  grantAnalyticsConsent,
} from "@/lib/analytics/client";
import type { AnalyticsConsent } from "@/lib/analytics/consent";

/**
 * The consent control for the portrait funnel's analytics (§9.6 item 2341).
 *
 * One line in the footer, not a modal: the plan's rule is that nothing is
 * collected before the visitor chooses, and a quiet honest control fits the
 * brand better than an interstitial.
 *
 * The cookie is a browser store that changes only from this control, so it is
 * read through `useSyncExternalStore` with a `null` server snapshot: the static
 * HTML says "off", which is true for a first visit and safe for every other
 * case, and the real choice replaces it on hydration without a mismatch. (A
 * `useEffect` + `setState` read is rejected by this repo's lint, and a lazy
 * initializer would render the cookie's value on the server and mismatch.)
 *
 * Withdrawing does two things, in this order: the Server Action detaches the
 * anonymous id from the customer's commissions (D-42 — otherwise the server-side
 * deposit/approval/balance events would keep arriving), then the cookies are
 * cleared. The local clear happens even if the server hop fails, because a
 * visitor's "off" must never depend on a network call.
 */

const listeners = new Set<() => void>();

const subscribe = (notify: () => void): (() => void) => {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
};

const readConsent = (): AnalyticsConsent | null => currentAnalyticsState().consent;
const serverConsent = (): AnalyticsConsent | null => null;

export interface AnalyticsConsentLabels {
  title: string;
  on: string;
  off: string;
  optIn: string;
  optOut: string;
}

export function AnalyticsConsentToggle({ labels }: { labels: AnalyticsConsentLabels }) {
  const consent = useSyncExternalStore(subscribe, readConsent, serverConsent);
  const [pending, setPending] = useState(false);
  const granted = consent === "granted";

  const toggle = async () => {
    if (!granted) {
      grantAnalyticsConsent();
      for (const notify of [...listeners]) notify();
      return;
    }

    setPending(true);
    try {
      await withdrawAnalyticsConsentAction();
    } catch {
      // The action reports its own failures; the local clear still runs.
    } finally {
      denyAnalyticsConsent();
      setPending(false);
      for (const notify of [...listeners]) notify();
    }
  };

  return (
    <div className="footer__analytics">
      <p className="footer__analytics-title">{labels.title}</p>
      <p className="footer__analytics-state" aria-live="polite">
        {granted ? labels.on : labels.off}
      </p>
      <button
        className="footer__analytics-button"
        type="button"
        onClick={toggle}
        disabled={pending}
        aria-busy={pending || undefined}
      >
        {granted ? labels.optOut : labels.optIn}
      </button>
    </div>
  );
}
