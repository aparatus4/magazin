import { z } from "zod";

import { sentryDsnProblem } from "@forma/contracts/observability";

import { isGooglePlaceId } from "@forma/contracts/google-reviews";

/**
 * Pure, side-effect-free validation of the storefront's environment.
 *
 * Kept free of `server-only` and of `process.env` reads so it can be reused by
 * the deployment check (`scripts/verify-env.mjs`), by the server accessors in
 * `./index.ts`, and by the unit tests. Values are never included in a message:
 * an issue names the variable and the reason only, so a bad run cannot leak a
 * key into build logs.
 */

export type EnvMode = "development" | "production";

export interface EnvIssue {
  variable: string;
  reason: string;
}

export class EnvironmentError extends Error {
  readonly issues: EnvIssue[];

  constructor(issues: EnvIssue[]) {
    super(
      `Invalid storefront environment (${issues.length} problem${issues.length === 1 ? "" : "s"}):\n` +
        issues.map((issue) => `  - ${issue.variable}: ${issue.reason}`).join("\n"),
    );
    this.name = "EnvironmentError";
    this.issues = issues;
  }
}

export interface DeploymentEnv {
  medusa: {
    backendUrl: string;
    publishableKey: string;
    /** Optional: the storefront sales channel the cart guard must see. */
    salesChannelId: string | null;
  } | null;
  site: { siteUrl: string; assetBaseUrl: string };
  currency: { rate: number | null; rateDate: string | null };
  chat: { whatsappPhone: string | null; messengerPage: string | null };
  newsletter: { apiKey: string | null; audienceId: string | null };
  search: { meilisearchHost: string | null; meilisearchApiKey: string | null };
  publicStripeKey: string | null;
  /**
   * The Umami collector (D-42), or null when this deployment has no analytics.
   * Server-only: the browser posts to this site's own route, never to the
   * collector, so no public URL or website id is needed on the client.
   */
  analytics: { url: string; websiteId: string; hostname: string } | null;
  /**
   * The Payload CMS origin (§9.8 Phase 5), or null when no CMS is configured.
   * Server-only: editorial content is read by Server Components, so the browser
   * never needs the origin and it is deliberately not a `NEXT_PUBLIC_*` value.
   */
  cms: { baseUrl: string } | null;
  /**
   * The attributed Google reviews band (§9.8 item 2614), or null when the
   * studio's Google profile is not configured. Server-only: the browser never
   * calls Places, and the key must not become a `NEXT_PUBLIC_*` value.
   */
  googleReviews: { apiKey: string; placeId: string; baseUrl: string | null } | null;
  /** Cloudflare Turnstile site key, or null when the challenge is not configured. */
  turnstileSiteKey: string | null;
  /**
   * Error monitoring (§9.9), or null when no Sentry project is configured.
   * Server-only: the browser posts errors to this site's own `/api/errors` and
   * the route forwards them, so the SDK — and this value — stay on the server.
   */
  sentry: { dsn: string | null };
}

export interface PublicEnv {
  medusaUrl: string | null;
  medusaPublishableKey: string | null;
  siteUrl: string | null;
  assetBaseUrl: string | null;
  stripePublishableKey: string | null;
  turnstileSiteKey: string | null;
}

export const PUBLIC_ENV_ALLOWLIST = [
  "NEXT_PUBLIC_MEDUSA_URL",
  "NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY",
  "NEXT_PUBLIC_SITE_URL",
  "NEXT_PUBLIC_ASSET_BASE_URL",
  "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY",
  // Public by design: the site key is what the browser challenge is rendered
  // with. The secret it pairs with stays in Medusa.
  "NEXT_PUBLIC_TURNSTILE_SITE_KEY",
] as const;

const LOOPBACK_FALLBACK = "http://localhost:3000";

const PLACEHOLDER_PATTERN =
  /(replace[-_ ]?me|changeme|change[-_ ]me|dummy|placeholder|your[-_ ]?(?:key|url|domain|number)|example\.(?:com|org|net))/i;

/** Names that must never be published to the browser, whatever their value. */
const MIS_SCOPED_PUBLIC_PATTERN =
  /(SECRET|PRIVATE|SERVICE_ROLE|PASSWORD|PASSWD|TOKEN|CREDENTIAL|ADMIN_KEY)/i;

const optionalText = z
  .string()
  .trim()
  .transform((value) => (value === "" ? undefined : value))
  .optional();

export const MIN_REVALIDATE_SECRET_LENGTH = 32;

/**
 * Why a `REVALIDATE_SECRET` value is unusable, or null when it is fine.
 * Exported so the accessor and the route apply exactly the same rule.
 */
export function revalidateSecretProblem(value: string): "placeholder" | "short" | null {
  if (PLACEHOLDER_PATTERN.test(value)) return "placeholder";
  if (value.length < MIN_REVALIDATE_SECRET_LENGTH) return "short";
  return null;
}

const shape = z.strictObject({
  MEDUSA_BACKEND_URL: optionalText,
  MEDUSA_PUBLISHABLE_KEY: optionalText,
  MEDUSA_SALES_CHANNEL_ID: optionalText,
  NEXT_PUBLIC_MEDUSA_URL: optionalText,
  NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: optionalText,
  NEXT_PUBLIC_SITE_URL: optionalText,
  NEXT_PUBLIC_ASSET_BASE_URL: optionalText,
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: optionalText,
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: optionalText,
  EUR_TO_RON_DISPLAY_RATE: optionalText,
  EUR_TO_RON_DISPLAY_RATE_DATE: optionalText,
  WHATSAPP_BUSINESS_PHONE: optionalText,
  MESSENGER_PAGE_USERNAME: optionalText,
  MEILISEARCH_HOST: optionalText,
  MEILISEARCH_API_KEY: optionalText,
  // The Payload CMS origin (§9.8 Phase 5). Server-side only, like the Medusa
  // backend URL: the storefront reads published editorial content from Server
  // Components, so the origin never reaches the browser.
  CMS_BASE_URL: optionalText,
  // The attributed Google reviews band (§9.8 item 2614). Both or neither: the
  // place id names the studio's Google Business Profile and the key reads it.
  // Server-only — the browser never talks to Places.
  GOOGLE_PLACE_ID: optionalText,
  GOOGLE_PLACES_API_KEY: optionalText,
  // Development only: a loopback stub that answers `places.get`, so the band can
  // be driven end to end without a real Google key. Ignored in production.
  GOOGLE_PLACES_BASE_URL: optionalText,
  RESEND_API_KEY: optionalText,
  RESEND_NEWSLETTER_AUDIENCE_ID: optionalText,
  REVALIDATE_SECRET: optionalText,
  // The Umami collector the analytics route forwards to (§9.6 item 2341).
  // Server-side only: `ANALYTICS_HOST` is public, but the browser never needs
  // it, so nothing here is a NEXT_PUBLIC_* value.
  UMAMI_URL: optionalText,
  UMAMI_WEBSITE_ID: optionalText,
  UMAMI_HOSTNAME: optionalText,
  // Error monitoring (§9.9). Server-only and optional: without it the SDK is
  // never imported and `/api/errors` answers 202. The browser never learns it —
  // a browser error is posted to this site's own route and forwarded from there.
  SENTRY_DSN: optionalText,
  SENTRY_ENVIRONMENT: optionalText,
});

type EnvShape = z.infer<typeof shape>;

const parseAbsoluteUrl = (value: string): URL | null => {
  try {
    return new URL(value);
  } catch {
    return null;
  }
};

const isLoopback = (url: URL) =>
  url.hostname === "localhost" ||
  url.hostname === "127.0.0.1" ||
  url.hostname === "[::1]" ||
  url.hostname === "::1" ||
  url.hostname.endsWith(".localhost");

/**
 * An origin the public internet cannot reach: loopback, or a single-label name
 * such as a compose service (`medusa`). A public host always carries a dot, so a
 * dotted-but-private name is deliberately *not* treated as internal — the point
 * is to recognise only what a browser could never resolve.
 */
const isInternalHost = (url: URL) => isLoopback(url) || !url.hostname.includes(".");

const hasPath = (url: URL) => url.pathname !== "/" || url.search !== "" || url.hash !== "";

const isIsoDate = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

const daysBetween = (from: Date, to: Date) =>
  Math.floor((to.getTime() - from.getTime()) / 86_400_000);

/**
 * Normalises a human-entered phone number and requires E.164 shape, matching
 * the values the product-page chat CTA will accept.
 */
const normalisePhone = (value: string | undefined): string | null => {
  if (!value) return null;
  const digits = value.replace(/\D/g, "");
  return /^[1-9]\d{7,14}$/.test(digits) ? digits : null;
};

const normaliseMessengerPage = (value: string | undefined): string | null => {
  if (!value) return null;
  return /^[A-Za-z0-9.]{5,80}$/.test(value) ? value : null;
};

export interface ParseOptions {
  mode: EnvMode;
  /** Treat missing Medusa credentials as an error (deployment checks). */
  requireMedusa?: boolean;
  /**
   * Reference date for the EUR-rate freshness rules. Deliberately optional:
   * Next.js forbids reading the clock while prerendering, so the render path
   * omits it and only the deployment gate (`verify:env`, `assertDeploymentConfig`)
   * enforces recency. Date format/validity is checked either way.
   */
  now?: Date;
}

/**
 * Validates the full server-side deployment configuration.
 *
 * Development tolerates loopback HTTP and missing values so a clean checkout can
 * still build and render its fallbacks. Production requires HTTPS absolute
 * origins, real (non-placeholder) credentials, and a recent EUR display rate.
 */
export function parseDeploymentEnv(
  raw: Record<string, string | undefined>,
  options: ParseOptions,
): DeploymentEnv {
  const { mode, requireMedusa = false, now = null } = options;
  const production = mode === "production";

  const picked = Object.fromEntries(
    Object.keys(shape.shape).map((key) => [key, raw[key]]),
  ) as Record<keyof EnvShape, string | undefined>;

  const issues: EnvIssue[] = [];
  const addIssue = (variable: string, reason: string) =>
    issues.push({ variable, reason });

  // Mis-scoped public variables are wrong in every mode.
  for (const key of Object.keys(raw)) {
    if (!key.startsWith("NEXT_PUBLIC_")) continue;
    if (MIS_SCOPED_PUBLIC_PATTERN.test(key)) {
      addIssue(key, "looks like a secret and must not be exposed to the browser");
    } else if (production && !(PUBLIC_ENV_ALLOWLIST as readonly string[]).includes(key)) {
      addIssue(key, "unknown public variable; add it to PUBLIC_ENV_ALLOWLIST deliberately");
    }
  }

  const parsed = shape.safeParse(picked);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      addIssue(String(issue.path[0] ?? "environment"), issue.message);
    }
    throw new EnvironmentError(issues);
  }

  const env = parsed.data;

  const validateOrigin = (
    key: keyof EnvShape,
    value: string | undefined,
    {
      required,
      httpsOnly,
      allowInternal = false,
    }: { required: boolean; httpsOnly: boolean; allowInternal?: boolean },
  ): URL | null => {
    if (!value) {
      if (required) addIssue(key, "is required");
      return null;
    }
    if (PLACEHOLDER_PATTERN.test(value)) {
      addIssue(key, "still holds a placeholder value");
      return null;
    }
    const url = parseAbsoluteUrl(value);
    if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) {
      addIssue(key, "must be an absolute http(s) URL");
      return null;
    }
    if (hasPath(url)) {
      addIssue(key, "must be an origin with no path, query, or fragment");
      return null;
    }
    // A private-network origin (loopback or a single-label compose service name)
    // is not something a browser could reach, so the production https rules —
    // which exist to keep the *browser* hop encrypted — do not apply to it.
    const internal = allowInternal && isInternalHost(url);
    if (httpsOnly && !internal && url.protocol !== "https:") {
      addIssue(key, "must use https in production");
      return null;
    }
    if (httpsOnly && !internal && isLoopback(url)) {
      addIssue(key, "must not point at localhost in production");
      return null;
    }
    return url;
  };

  const backendUrl = validateOrigin("MEDUSA_BACKEND_URL", env.MEDUSA_BACKEND_URL, {
    required: production || requireMedusa,
    httpsOnly: production,
    // The server hop in a single-box deploy is `http://medusa:9000` on the
    // compose network: no TLS, and not a name the browser ever sees.
    allowInternal: true,
  });

  const publishableKey = env.MEDUSA_PUBLISHABLE_KEY;
  if (!publishableKey) {
    if (production || requireMedusa) addIssue("MEDUSA_PUBLISHABLE_KEY", "is required");
  } else if (PLACEHOLDER_PATTERN.test(publishableKey)) {
    addIssue("MEDUSA_PUBLISHABLE_KEY", "still holds a placeholder value");
  } else if (production && !publishableKey.startsWith("pk_")) {
    addIssue("MEDUSA_PUBLISHABLE_KEY", "must be a Medusa publishable key (pk_...)");
  }

  // Optional: when set, the cart guard requires every cart to belong to this
  // sales channel. Without it the publishable key's own channel scoping is the
  // control, so a clean development checkout still works.
  let salesChannelId: string | null = null;
  const rawSalesChannelId = env.MEDUSA_SALES_CHANNEL_ID;
  if (rawSalesChannelId) {
    if (PLACEHOLDER_PATTERN.test(rawSalesChannelId)) {
      if (production) addIssue("MEDUSA_SALES_CHANNEL_ID", "still holds a placeholder value");
    } else if (!/^sc_[0-9A-Za-z]{6,64}$/.test(rawSalesChannelId)) {
      addIssue("MEDUSA_SALES_CHANNEL_ID", "must be a Medusa sales channel id (sc_...)");
    } else {
      salesChannelId = rawSalesChannelId;
    }
  }

  const publicMedusaUrl = env.NEXT_PUBLIC_MEDUSA_URL;
  if (publicMedusaUrl) {
    const url = validateOrigin("NEXT_PUBLIC_MEDUSA_URL", publicMedusaUrl, {
      required: false,
      httpsOnly: production,
    });
    // An internal backend URL cannot share an origin with the public one and does
    // not need to: `http://medusa:9000` is this stack's API, reached over the
    // compose network, while the browser is sent to the public origin. Two
    // *public* origins that disagree are still a deployment error.
    const backendIsInternal = backendUrl ? isInternalHost(backendUrl) : false;
    if (url && backendUrl && !backendIsInternal && url.origin !== backendUrl.origin) {
      addIssue(
        "NEXT_PUBLIC_MEDUSA_URL",
        "must match the MEDUSA_BACKEND_URL origin so the browser and server talk to one backend",
      );
    }
  }

  const publicPublishableKey = env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY;
  if (publicPublishableKey) {
    if (PLACEHOLDER_PATTERN.test(publicPublishableKey)) {
      addIssue("NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY", "still holds a placeholder value");
    } else if (production && !publicPublishableKey.startsWith("pk_")) {
      addIssue(
        "NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY",
        "must be a Medusa publishable key (pk_...)",
      );
    }
    if (publishableKey && publicPublishableKey !== publishableKey) {
      addIssue(
        "NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY",
        "must match MEDUSA_PUBLISHABLE_KEY so both clients use one key",
      );
    }
  }

  const siteUrlUrl = validateOrigin("NEXT_PUBLIC_SITE_URL", env.NEXT_PUBLIC_SITE_URL, {
    required: production,
    httpsOnly: production,
  });
  const siteUrl = siteUrlUrl ? siteUrlUrl.origin : LOOPBACK_FALLBACK;

  const assetUrl = validateOrigin("NEXT_PUBLIC_ASSET_BASE_URL", env.NEXT_PUBLIC_ASSET_BASE_URL, {
    required: false,
    httpsOnly: production,
  });
  const assetBaseUrl = assetUrl ? assetUrl.origin : siteUrl;

  let rate: number | null = null;
  const rawRate = env.EUR_TO_RON_DISPLAY_RATE;
  if (rawRate) {
    if (PLACEHOLDER_PATTERN.test(rawRate)) {
      if (production) addIssue("EUR_TO_RON_DISPLAY_RATE", "still holds a placeholder value");
    } else {
      const value = Number(rawRate.replace(",", "."));
      if (!Number.isFinite(value) || value < 1 || value > 50) {
        addIssue("EUR_TO_RON_DISPLAY_RATE", "must be a number between 1 and 50 (RON per EUR)");
      } else {
        rate = value;
      }
    }
  }

  let rateDate: string | null = null;
  const rawRateDate = env.EUR_TO_RON_DISPLAY_RATE_DATE;
  if (rate !== null && rawRateDate === undefined) {
    addIssue("EUR_TO_RON_DISPLAY_RATE_DATE", "is required when a display rate is set");
  } else if (rawRateDate !== undefined) {
    if (!isIsoDate(rawRateDate)) {
      addIssue("EUR_TO_RON_DISPLAY_RATE_DATE", "must be a valid YYYY-MM-DD date");
    } else if (production && now) {
      const date = new Date(`${rawRateDate}T00:00:00Z`);
      const ageDays = daysBetween(date, now);
      if (ageDays < 0) {
        addIssue("EUR_TO_RON_DISPLAY_RATE_DATE", "must not be in the future");
      } else if (ageDays > 365) {
        addIssue(
          "EUR_TO_RON_DISPLAY_RATE_DATE",
          "is more than a year old; refresh the indicative EUR rate",
        );
      } else {
        rateDate = rawRateDate;
      }
    } else {
      rateDate = rawRateDate;
    }
  }

  if (production && rate !== null && rateDate === null) {
    // Never display an indicative conversion without an accepted rate date.
    rate = null;
  }

  const whatsappPhone = normalisePhone(env.WHATSAPP_BUSINESS_PHONE);
  if (env.WHATSAPP_BUSINESS_PHONE && !whatsappPhone && production) {
    addIssue("WHATSAPP_BUSINESS_PHONE", "must be an E.164 phone number (e.g. +40712345678)");
  }

  const messengerPage = normaliseMessengerPage(env.MESSENGER_PAGE_USERNAME);
  if (env.MESSENGER_PAGE_USERNAME && !messengerPage && production) {
    addIssue(
      "MESSENGER_PAGE_USERNAME",
      "must be a Facebook page username (letters, digits, dots; 5-80 characters)",
    );
  }

  const meiliUrl = validateOrigin("MEILISEARCH_HOST", env.MEILISEARCH_HOST, {
    required: false,
    httpsOnly: production,
    // Same reasoning as MEDUSA_BACKEND_URL: the search box is reached over the
    // compose network (`http://meilisearch:7700`), where TLS has nothing to add
    // and the name is not browser-resolvable.
    allowInternal: true,
  });

  // Search is an enhancement, never a launch dependency: a missing host or key
  // disables suggestions and leaves `/search` on the Store API path. A key is
  // only meaningful with a host, and production needs real (non-placeholder)
  // key material — Meilisearch rejects a master key shorter than 16 bytes.
  let meiliApiKey: string | null = null;
  const rawMeiliKey = env.MEILISEARCH_API_KEY;
  if (rawMeiliKey) {
    if (PLACEHOLDER_PATTERN.test(rawMeiliKey)) {
      if (production) addIssue("MEILISEARCH_API_KEY", "still holds a placeholder value");
    } else if (meiliUrl) {
      meiliApiKey = rawMeiliKey;
    } else {
      addIssue("MEILISEARCH_API_KEY", "is set without MEILISEARCH_HOST");
    }
  } else if (production && meiliUrl) {
    addIssue("MEILISEARCH_API_KEY", "is required when MEILISEARCH_HOST is set");
  }

  // Server-only webhook signing key. Not returned from this function: it must
  // never reach a public DTO or a client bundle.
  const revalidateSecret = env.REVALIDATE_SECRET;
  if (revalidateSecret) {
    const problem = revalidateSecretProblem(revalidateSecret);
    if (problem === "placeholder") {
      addIssue("REVALIDATE_SECRET", "still holds a placeholder value");
    } else if (problem === "short") {
      addIssue(
        "REVALIDATE_SECRET",
        `must be at least ${MIN_REVALIDATE_SECRET_LENGTH} characters of HMAC key material`,
      );
    }
  }

  // Newsletter signup needs a Resend key that may create contacts and the
  // audience those contacts land in. The send-only key the order emails use
  // cannot list or create audiences, so this pair is separate and optional:
  // without it the band renders its copy-only state instead of a form.
  const resendKey = env.RESEND_API_KEY;
  const audienceId = env.RESEND_NEWSLETTER_AUDIENCE_ID;
  let newsletterApiKey: string | null = null;
  let newsletterAudienceId: string | null = null;
  if (resendKey || audienceId) {
    if (!resendKey || !audienceId) {
      addIssue(
        "RESEND_NEWSLETTER_AUDIENCE_ID",
        "is required together with RESEND_API_KEY; newsletter signup stays off without both",
      );
    } else if (PLACEHOLDER_PATTERN.test(resendKey)) {
      addIssue("RESEND_API_KEY", "still holds a placeholder value");
    } else if (!/^re_[A-Za-z0-9_]{8,}$/.test(resendKey)) {
      addIssue("RESEND_API_KEY", "must be a Resend API key (re_...)");
    } else if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(audienceId)) {
      addIssue("RESEND_NEWSLETTER_AUDIENCE_ID", "must be a Resend audience id (UUID)");
    } else {
      newsletterApiKey = resendKey;
      newsletterAudienceId = audienceId;
    }
  }

  // A Turnstile site key is public and optional: it selects which challenge the
  // browser renders. The secret it pairs with is Medusa's, and a placeholder
  // here disables the widget rather than shipping a broken challenge.
  const rawTurnstileKey = env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  const turnstileSiteKey: string | null =
    rawTurnstileKey && !PLACEHOLDER_PATTERN.test(rawTurnstileKey) && rawTurnstileKey.startsWith("0x")
      ? rawTurnstileKey
      : null;
  if (rawTurnstileKey && !turnstileSiteKey) {
    addIssue("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "must be a Turnstile site key (0x...)");
  }

  // Error monitoring (§9.9). Optional in every mode: with no DSN the SDK is
  // never imported. When one is set it must be a real DSN — a placeholder or a
  // truncated copy is accepted by the SDK and then drops every event, which
  // looks exactly like a quiet, healthy project.
  let sentryDsn: string | null = null;
  const rawSentryDsn = env.SENTRY_DSN;
  if (rawSentryDsn) {
    const problem = sentryDsnProblem(rawSentryDsn, { requireHttps: production });
    if (problem === "placeholder") {
      addIssue("SENTRY_DSN", "still holds a placeholder value");
    } else if (problem === "insecure") {
      addIssue("SENTRY_DSN", "must use https in production");
    } else if (problem !== null) {
      addIssue(
        "SENTRY_DSN",
        "must be a Sentry DSN (https://<public-key>@<host>/<project-id>)",
      );
    } else {
      sentryDsn = rawSentryDsn;
    }
  }

  const stripeKey = env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
  if (stripeKey) {
    if (PLACEHOLDER_PATTERN.test(stripeKey)) {
      addIssue("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "still holds a placeholder value");
    } else if (!stripeKey.startsWith("pk_")) {
      addIssue(
        "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY",
        "must be a publishable key (pk_...); secret keys never belong in the browser",
      );
    }
  }

  // The Umami collector (§9.6 item 2341, D-42). Analytics is an enhancement,
  // never a launch dependency: a missing URL, website id or hostname leaves the
  // route answering "nothing sent" and the funnel pages working untouched. When
  // a value *is* set it must be real — a placeholder or a malformed website id
  // is a typo that would otherwise collect nothing forever.
  let analytics: DeploymentEnv["analytics"] = null;
  const rawAnalyticsUrl = env.UMAMI_URL;
  const rawWebsiteId = env.UMAMI_WEBSITE_ID;
  if (rawAnalyticsUrl || rawWebsiteId) {
    // Deliberately not https-only: the collector is reached over the compose
    // network (`http://umami:3000`), which never leaves the box. The browser
    // never sees this URL — it posts to this site.
    const analyticsUrl = validateOrigin("UMAMI_URL", rawAnalyticsUrl, {
      required: true,
      httpsOnly: false,
    });

    const websiteId = rawWebsiteId?.trim() ?? "";
    const websiteIdLooksRight =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(websiteId);
    if (!websiteId) {
      addIssue("UMAMI_WEBSITE_ID", "is required when UMAMI_URL is set");
    } else if (PLACEHOLDER_PATTERN.test(websiteId)) {
      addIssue("UMAMI_WEBSITE_ID", "still holds a placeholder value");
    } else if (!websiteIdLooksRight) {
      addIssue("UMAMI_WEBSITE_ID", "must be an Umami website id (UUID)");
    }

    const hostname = (env.UMAMI_HOSTNAME?.trim() || siteUrlUrl?.hostname || "").toLowerCase();
    if (!hostname) {
      addIssue("UMAMI_HOSTNAME", "is required when UMAMI_URL is set (or set NEXT_PUBLIC_SITE_URL)");
    }

    if (analyticsUrl && websiteId && websiteIdLooksRight && hostname) {
      analytics = { url: analyticsUrl.origin, websiteId, hostname };
    }
  }

  // The Payload CMS origin (§9.8 Phase 5). Optional in every mode: without it
  // the projects pages render their honest "no case studies yet" state instead
  // of failing. When it *is* set it must be a clean origin, and production
  // requires https and a non-loopback host — a CMS on plain http would put
  // editorial content and the revalidation webhook on an unencrypted leg.
  const cmsUrl = validateOrigin("CMS_BASE_URL", env.CMS_BASE_URL, {
    required: false,
    httpsOnly: production,
  });

  // The attributed Google reviews band (§9.8 item 2614). Optional, and a pair:
  // a place id without a key (or the reverse) is a typo that would fetch
  // nothing forever, so half a pair is an issue rather than a half-on band. The
  // key is server-only, and a review we cannot attribute is never shown — that
  // rule lives in `lib/reviews/google.ts`.
  let googleReviews: DeploymentEnv["googleReviews"] = null;
  const rawPlaceId = env.GOOGLE_PLACE_ID?.trim() ?? "";
  const rawPlacesKey = env.GOOGLE_PLACES_API_KEY?.trim() ?? "";
  if (rawPlaceId || rawPlacesKey) {
    const placeIdOk = isGooglePlaceId(rawPlaceId);
    const keyOk = /^AIza[0-9A-Za-z_-]{20,}$/.test(rawPlacesKey);

    if (!rawPlaceId) {
      addIssue(
        "GOOGLE_PLACE_ID",
        "is required together with GOOGLE_PLACES_API_KEY; the Google band stays off without both",
      );
    } else if (!placeIdOk) {
      addIssue("GOOGLE_PLACE_ID", "must be a Google place id (ChIJ… or places/ChIJ…)");
    }

    if (!rawPlacesKey) {
      addIssue(
        "GOOGLE_PLACES_API_KEY",
        "is required together with GOOGLE_PLACE_ID; the Google band stays off without both",
      );
    } else if (PLACEHOLDER_PATTERN.test(rawPlacesKey)) {
      addIssue("GOOGLE_PLACES_API_KEY", "still holds a placeholder value");
    } else if (!keyOk) {
      addIssue("GOOGLE_PLACES_API_KEY", "must be a Google API key (AIza…)");
    }

    if (placeIdOk && keyOk && !PLACEHOLDER_PATTERN.test(rawPlacesKey)) {
      // A stub origin is a development convenience: production always talks to
      // Google, and a non-loopback or malformed value is simply ignored rather
      // than becoming a deployment error nobody asked for.
      let googleBaseUrl: string | null = null;
      const rawGoogleBase = env.GOOGLE_PLACES_BASE_URL?.trim() ?? "";
      if (!production && rawGoogleBase) {
        const parsedBase = validateOrigin("GOOGLE_PLACES_BASE_URL", rawGoogleBase, {
          required: false,
          httpsOnly: false,
        });
        if (parsedBase && isLoopback(parsedBase)) googleBaseUrl = parsedBase.origin;
      }

      googleReviews = {
        apiKey: rawPlacesKey,
        placeId: rawPlaceId.replace(/^places\//, ""),
        baseUrl: googleBaseUrl,
      };
    }
  }

  if (issues.length > 0) {
    throw new EnvironmentError(issues);
  }

  return {
    medusa:
      backendUrl && publishableKey
        ? { backendUrl: backendUrl.origin, publishableKey, salesChannelId }
        : null,
    site: { siteUrl, assetBaseUrl },
    currency: { rate, rateDate },
    chat: { whatsappPhone, messengerPage },
    newsletter: { apiKey: newsletterApiKey, audienceId: newsletterAudienceId },
    search: {
      meilisearchHost: meiliUrl ? meiliUrl.origin : null,
      meilisearchApiKey: meiliApiKey,
    },
    publicStripeKey: stripeKey ?? null,
    analytics,
    cms: cmsUrl ? { baseUrl: cmsUrl.origin } : null,
    googleReviews,
    turnstileSiteKey: turnstileSiteKey ?? null,
    sentry: { dsn: sentryDsn },
  };
}

/**
 * Browser-safe subset. Only values that are safe to ship in the client bundle;
 * nothing here is required, so a build without configuration still compiles.
 */
export function parsePublicEnv(
  raw: Record<string, string | undefined>,
  options: { mode: EnvMode },
): PublicEnv {
  const deployment = parseDeploymentEnv(raw, options);

  return {
    medusaUrl: deployment.medusa?.backendUrl ?? null,
    medusaPublishableKey: deployment.medusa?.publishableKey ?? null,
    siteUrl: deployment.site.siteUrl,
    assetBaseUrl: deployment.site.assetBaseUrl,
    stripePublishableKey: deployment.publicStripeKey,
    turnstileSiteKey: deployment.turnstileSiteKey,
  };
}
