import type { AnalyticsEvent, AnalyticPropertyValue } from "@forma/contracts/analytics";

import {
  clearedAnalyticsCookies,
  formatAnonymousId,
  prepareAnalyticsEvent,
  readAnalyticsState,
  serializeAnalyticsIdCookie,
  serializeConsentCookie,
  type AnalyticsState,
} from "./consent";

/**
 * The browser half of the portrait funnel (D-42).
 *
 * There is no Umami script tag and no page-view tracking: the tracker posts one
 * allowlisted event at a time to this site's own `/api/analytics/events`, which
 * validates it again and forwards it to the collector. Two consequences worth
 * stating, because both are deliberate:
 *
 * - Nothing reaches a third-party origin from the browser (no cross-origin
 *   request, no `document.referrer`, no page URL) — which is also why no ad
 *   blocker sees it as a tracker and why a commission id in the path can never
 *   travel.
 * - Every function here is best-effort. Analytics is never allowed to break a
 *   purchase or an upload, so a refusal is a console line with a code and a
 *   silent return, never a throw.
 */

/** Session-scoped record of what was already sent, so a remount is not a hit. */
const SENT_STORAGE_KEY = "forma_analytics_sent";
const SENT_LIMIT = 100;
const ENDPOINT = "/api/analytics/events";

type SentRecord = string[];

const memorySent = new Set<string>();

const readSent = (): SentRecord => {
  try {
    const raw = window.sessionStorage.getItem(SENT_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
};

const writeSent = (record: SentRecord): void => {
  try {
    window.sessionStorage.setItem(SENT_STORAGE_KEY, JSON.stringify(record.slice(-SENT_LIMIT)));
  } catch {
    // Storage unavailable (private mode): the in-memory set still dedupes this
    // document's own remounts, which is the case that repeats.
  }
};

const alreadySent = (key: string): boolean => {
  if (memorySent.has(key)) return true;
  return readSent().includes(key);
};

const rememberSent = (key: string): void => {
  memorySent.add(key);
  if (memorySent.size > SENT_LIMIT) {
    const [oldest] = memorySent;
    if (oldest !== undefined) memorySent.delete(oldest);
  }
  const record = readSent();
  if (!record.includes(key)) writeSent([...record, key]);
};

const isSecureContext = (): boolean => window.location.protocol === "https:";

const canUseBrowser = (): boolean =>
  typeof window !== "undefined" && typeof document !== "undefined";

/** The current decision and identity, as the page sees them. */
export function currentAnalyticsState(): AnalyticsState {
  if (!canUseBrowser()) return { consent: null, id: null };
  return readAnalyticsState(document.cookie);
}

/**
 * Turns analytics on: mints the anonymous id when there is none, records the
 * choice, and returns the state the page should render.
 *
 * Minting here (rather than at first event) means the same id is already in the
 * cookie when the brief is submitted, so Medusa can carry it on the commission
 * and the server-side payment events join this visitor's funnel.
 */
export function grantAnalyticsConsent(): AnalyticsState {
  if (!canUseBrowser()) return { consent: null, id: null };

  const secure = isSecureContext();
  const existing = readAnalyticsState(document.cookie);
  const id = existing.id ?? formatAnonymousId(crypto.getRandomValues(new Uint8Array(16)));

  if (id === null) {
    // A browser without a working CSPRNG gets no analytics rather than a weak
    // identity; the choice is still recorded so the control reads honestly.
    console.warn("[analytics] Could not mint an anonymous id; analytics stays off.");
    document.cookie = serializeConsentCookie("denied", secure);
    return { consent: "denied", id: null };
  }

  document.cookie = serializeAnalyticsIdCookie(id, secure);
  document.cookie = serializeConsentCookie("granted", secure);
  return { consent: "granted", id };
}

/** Turns analytics off and clears the identity with it. */
export function denyAnalyticsConsent(): AnalyticsState {
  if (!canUseBrowser()) return { consent: null, id: null };

  for (const cookie of clearedAnalyticsCookies(isSecureContext())) {
    document.cookie = cookie;
  }
  for (const key of [...memorySent]) memorySent.delete(key);

  return { consent: "denied", id: null };
}

/**
 * Sends one funnel event, if (and only if) this visitor consented.
 *
 * The body is validated against the shared allowlist before it leaves the page,
 * so a caller that passes a note, a filename or a URL fails here with a code
 * instead of being counted. `keepalive` lets a beacon survive the navigation that
 * usually follows the event (start → the commission page).
 */
export function trackEvent(
  name: AnalyticsEvent,
  data?: Record<string, AnalyticPropertyValue>,
): void {
  if (!canUseBrowser()) return;

  const state = readAnalyticsState(document.cookie);
  if (state.consent !== "granted" || !state.id) return;

  const prepared = prepareAnalyticsEvent({ name, id: state.id, data });
  if (!prepared.ok) {
    console.warn(`[analytics] Refused ${name}: ${prepared.reason}.`);
    return;
  }

  if (alreadySent(prepared.dedupeKey)) return;
  rememberSent(prepared.dedupeKey);

  try {
    void fetch(ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(prepared.body),
      cache: "no-store",
      keepalive: true,
      credentials: "same-origin",
    }).catch(() => {
      // A dropped beacon is not an error the shopper should see, and a retry
      // would double-count a step of the funnel.
    });
  } catch {
    // A browser that refuses the request constructor (CSP, offline) behaves
    // like a dropped beacon.
  }
}
