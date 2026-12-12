import {
  ANONYMOUS_ANALYTICS_ID_PATTERN,
  type AnalyticsEvent,
  type AnalyticsEventPayload,
  type AnalyticPropertyValue,
  analyticsDedupeKey,
  validateAnalyticsEvent,
} from "@forma/contracts/analytics";

/**
 * The consent gate for the portrait funnel's analytics (D-42).
 *
 * Pure and dependency-free on purpose: no `server-only`, no `next/headers`, no
 * `process.env`, no clock. The cookie string is an input, so every decision here
 * can be exercised by `node --test` without a request, a browser or a collector.
 *
 * Umami is cookieless and does not fingerprint, but D-42 keeps the consent
 * decision an application rule rather than a vendor one: nothing is minted,
 * stored or sent until the visitor turns analytics on from the footer. Declining
 * (or never choosing) means this module answers `null` for the id and the
 * tracker in `./client.ts` never posts.
 */

/** `granted` or `denied`. Absent means the visitor never chose. */
export const ANALYTICS_CONSENT_COOKIE = "forma_analytics_consent";

/**
 * The anonymous distinct id. Separate from the consent cookie so a withdrawal
 * can drop one identity without losing the other's record of the choice — and so
 * the id can be rotated by clearing one value.
 */
export const ANALYTICS_ID_COOKIE = "forma_analytics_id";

/**
 * Six months, the usual ceiling for a non-essential preference. A new visit
 * after this asks again rather than assuming.
 */
export const ANALYTICS_CONSENT_MAX_AGE_SECONDS = 180 * 24 * 60 * 60;

export type AnalyticsConsent = "granted" | "denied";

export interface AnalyticsState {
  /** `null` until the visitor makes a choice. */
  consent: AnalyticsConsent | null;
  /** Present only while consent is granted; cleared on withdrawal. */
  id: string | null;
}

/** Reads one cookie out of a `Cookie:` header, verbatim. */
export function readCookieValue(
  cookieHeader: string | null | undefined,
  name: string,
): string | null {
  if (!cookieHeader) return null;

  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    const value = part.slice(separator + 1).trim();
    return value.length > 0 ? value : null;
  }

  return null;
}

/**
 * The whole state, from one header read.
 *
 * An id is only ever reported alongside a granted choice: a cookie left behind
 * by an older build, a hand-edited value or a withdrawal that raced the page
 * render cannot make this module hand out an identity the visitor withdrew.
 */
export function readAnalyticsState(cookieHeader: string | null | undefined): AnalyticsState {
  const consentValue = readCookieValue(cookieHeader, ANALYTICS_CONSENT_COOKIE);
  const consent: AnalyticsConsent | null =
    consentValue === "granted" || consentValue === "denied" ? consentValue : null;

  if (consent !== "granted") return { consent, id: null };

  const id = readCookieValue(cookieHeader, ANALYTICS_ID_COOKIE);
  return {
    consent,
    id: id !== null && ANONYMOUS_ANALYTICS_ID_PATTERN.test(id) ? id : null,
  };
}

const secureSuffix = (secure: boolean) => (secure ? "; Secure" : "");

/** The `Set-Cookie`-shaped value the browser writes with `document.cookie`. */
export function serializeConsentCookie(consent: AnalyticsConsent, secure: boolean): string {
  return `${ANALYTICS_CONSENT_COOKIE}=${consent}; Path=/; Max-Age=${ANALYTICS_CONSENT_MAX_AGE_SECONDS}; SameSite=Lax${secureSuffix(secure)}`;
}

export function serializeAnalyticsIdCookie(id: string, secure: boolean): string {
  if (!ANONYMOUS_ANALYTICS_ID_PATTERN.test(id)) {
    throw new Error("refusing to store a non-anonymous analytics id");
  }
  return `${ANALYTICS_ID_COOKIE}=${id}; Path=/; Max-Age=${ANALYTICS_CONSENT_MAX_AGE_SECONDS}; SameSite=Lax${secureSuffix(secure)}`;
}

/**
 * The withdrawal: both values expire immediately, so the next page render has no
 * id and the collector receives nothing from this browser.
 */
export function clearedAnalyticsCookies(secure: boolean): string[] {
  const expire = `Path=/; Max-Age=0; SameSite=Lax${secureSuffix(secure)}`;
  return [
    `${ANALYTICS_CONSENT_COOKIE}=denied; ${expire}`,
    `${ANALYTICS_ID_COOKIE}=; ${expire}`,
  ];
}

/**
 * A 16-byte random value as 32 lowercase hex characters (D-42's shape).
 *
 * Takes the bytes rather than minting them so the formatting is testable; the
 * caller supplies `crypto.getRandomValues`. Anything shorter than 16 bytes is
 * refused instead of padded — a weak id must fail, not look valid.
 */
export function formatAnonymousId(bytes: Uint8Array): string | null {
  if (!(bytes instanceof Uint8Array) || bytes.length < 16) return null;

  let hex = "";
  for (const byte of bytes.subarray(0, 16)) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return ANONYMOUS_ANALYTICS_ID_PATTERN.test(hex) ? hex : null;
}

/**
 * Validates one outgoing event and returns the exact body to post, or a refusal
 * reason. Re-exported here so the client tracker and its tests share one entry
 * point; the rules themselves live in the shared contract.
 */
export type TrackVerdict =
  | { ok: true; body: AnalyticsEventPayload; dedupeKey: string }
  | { ok: false; reason: string };

export function prepareAnalyticsEvent(input: {
  name: AnalyticsEvent;
  id: string | null;
  data?: Record<string, AnalyticPropertyValue>;
}): TrackVerdict {
  const verdict = validateAnalyticsEvent({
    name: input.name,
    id: input.id,
    ...(input.data ? { data: input.data } : {}),
  });

  if (!verdict.ok) return { ok: false, reason: verdict.reason };
  return { ok: true, body: verdict.event, dedupeKey: analyticsDedupeKey(verdict.event) };
}
