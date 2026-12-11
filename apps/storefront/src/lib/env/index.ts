import "server-only";
import {
  EnvironmentError,
  parseDeploymentEnv,
  revalidateSecretProblem,
  type DeploymentEnv,
  type EnvMode,
} from "./schema";

export { EnvironmentError } from "./schema";

export class MissingMedusaConfigError extends Error {
  constructor() {
    super(
      "MEDUSA_BACKEND_URL and MEDUSA_PUBLISHABLE_KEY must be set to read the catalogue.",
    );
    this.name = "MissingMedusaConfigError";
  }
}

export interface MedusaEnv {
  baseUrl: string;
  publishableKey: string;
  /** Optional storefront sales channel enforced by the cart guard. */
  salesChannelId: string | null;
}

/**
 * `next build` runs with NODE_ENV=production but has no deployment
 * configuration. Request-time policy stays strict while a build keeps the
 * documented fallbacks; `pnpm verify:env` is the deployment gate that rejects
 * a real production environment missing required values.
 *
 * The build phase is checked before NODE_ENV: without it `next build` demands
 * HTTPS origins and a real publishable key, so a local build with the loopback
 * backend could never render the catalogue. Runtime (`next start`) has
 * NODE_ENV=production and no NEXT_PHASE, so it stays strict.
 */
const isBuildPhase = () => process.env.NEXT_PHASE === "phase-production-build";

const getMode = (): EnvMode =>
  process.env.NODE_ENV === "production" && !isBuildPhase()
    ? "production"
    : "development";

const parseCurrentEnv = (overrides: { requireMedusa?: boolean; now?: Date } = {}) =>
  parseDeploymentEnv(process.env as Record<string, string | undefined>, {
    mode: getMode(),
    requireMedusa: overrides.requireMedusa ?? false,
    now: overrides.now,
  });

export function getMedusaEnv(): MedusaEnv {
  // Catalogue reads fail closed: without credentials the caller renders its
  // fallback instead of hitting a half-configured backend.
  let env: DeploymentEnv;
  try {
    env = parseCurrentEnv();
  } catch (error) {
    if (error instanceof EnvironmentError) {
      throw new MissingMedusaConfigError();
    }
    throw error;
  }

  if (!env.medusa) {
    throw new MissingMedusaConfigError();
  }

  return {
    baseUrl: env.medusa.backendUrl,
    publishableKey: env.medusa.publishableKey,
    salesChannelId: env.medusa.salesChannelId,
  };
}

export function getSiteUrl(): string {
  const production = getMode() === "production";

  try {
    return parseCurrentEnv().site.siteUrl;
  } catch (error) {
    if (!production || isBuildPhase()) {
      return "http://localhost:3000";
    }
    throw error;
  }
}

/**
 * May this origin be crawled? `SITE_INDEXABLE=true`, and nothing else.
 *
 * Read from the process environment rather than through the deployment parser so
 * it works in `next.config.ts`, where the `@/lib/env` alias and `server-only`
 * cannot be resolved. `robots.txt` is prerendered at build time, so flipping this
 * needs a rebuild — the same contract as the `NEXT_PUBLIC_*` values, and the
 * reason the deploy exposes it as a build argument.
 *
 * Fail-closed by design: the deployed shop carries provisional prices and says
 * orders open at launch, and a missing variable must not be what publishes it.
 */
export function isSiteIndexable(): boolean {
  return (process.env.SITE_INDEXABLE ?? "").trim().toLowerCase() === "true";
}

export function getChatDestinations(): {
  whatsappPhone: string | null;
  messengerPage: string | null;
} {
  const production = getMode() === "production";

  try {
    return parseCurrentEnv().chat;
  } catch (error) {
    // An invalid chat configuration must never take the store down; the CTA is
    // optional and hidden, and `pnpm verify:env` fails the deployment instead.
    if (error instanceof EnvironmentError) {
      return { whatsappPhone: null, messengerPage: null };
    }
    if (!production) return { whatsappPhone: null, messengerPage: null };
    throw error;
  }
}

/**
 * The Stripe publishable key, or null when card payment is not configured.
 * Publishable keys are browser-safe by design; the secret key stays in the
 * Medusa backend and never enters this bundle.
 */
export function getStripePublishableKey(): string | null {
  try {
    return parseCurrentEnv().publicStripeKey;
  } catch (error) {
    if (error instanceof EnvironmentError) return null;
    throw error;
  }
}

/**
 * The Turnstile site key, or null when the challenge is not configured.
 *
 * Public by design — it only selects which challenge the browser renders. A
 * null value renders no widget at all, which is the honest state: the Medusa
 * side is what refuses a new account without a token.
 */
export function getTurnstileSiteKey(): string | null {
  try {
    return parseCurrentEnv().turnstileSiteKey;
  } catch (error) {
    if (error instanceof EnvironmentError) return null;
    throw error;
  }
}

export function getCurrencyDisplay(): { rate: number | null; rateDate: string | null } {
  try {
    return parseCurrentEnv().currency;
  } catch (error) {
    if (error instanceof EnvironmentError) {
      return { rate: null, rateDate: null };
    }
    throw error;
  }
}

/**
 * HMAC key for `/api/revalidate`. Returns null when unset or invalid so the
 * route fails closed instead of accepting unsigned requests.
 */
export function getRevalidateSecret(): string | null {
  const raw = process.env.REVALIDATE_SECRET?.trim();
  if (!raw) return null;

  // Only this variable is judged here: an unrelated environment problem must
  // not silently disable (or enable) webhook authentication.
  return revalidateSecretProblem(raw) === null ? raw : null;
}

/**
 * Server-only Meilisearch credentials, or null when search is not configured.
 *
 * Fails closed to "disabled" rather than throwing: suggestions are an
 * enhancement, so a broken search configuration must not take a catalogue page
 * down (the deploy gate `verify:env` reports it instead).
 */
export function getSearchConfig(): { host: string; apiKey: string } | null {
  let search: DeploymentEnv["search"];
  try {
    search = parseCurrentEnv().search;
  } catch (error) {
    if (error instanceof EnvironmentError) return null;
    throw error;
  }

  if (!search.meilisearchHost || !search.meilisearchApiKey) return null;

  return { host: search.meilisearchHost, apiKey: search.meilisearchApiKey };
}

/**
 * Resend credentials for the newsletter list, or null when signup is not
 * configured. Fails closed to "off" like the chat CTA: the home band must keep
 * rendering when the provider is unset, and `verify:env` reports the gate.
 */
export function getNewsletterConfig(): { apiKey: string; audienceId: string } | null {
  let newsletter: DeploymentEnv["newsletter"];
  try {
    newsletter = parseCurrentEnv().newsletter;
  } catch (error) {
    if (error instanceof EnvironmentError) return null;
    throw error;
  }

  if (!newsletter.apiKey || !newsletter.audienceId) return null;

  return { apiKey: newsletter.apiKey, audienceId: newsletter.audienceId };
}

/**
 * The Umami collector's coordinates, or null when analytics is not configured.
 *
 * Fails closed to "off" like search and the newsletter: the funnel must keep
 * working when the box has no analytics yet, and `verify:env` is where a
 * half-configured deployment is reported. The caller (`/api/analytics/events`)
 * answers "nothing sent" instead of a 500.
 */
export function getAnalyticsConfig(): { url: string; websiteId: string; hostname: string } | null {
  let analytics: DeploymentEnv["analytics"];
  try {
    analytics = parseCurrentEnv().analytics;
  } catch (error) {
    if (error instanceof EnvironmentError) return null;
    throw error;
  }

  return analytics;
}

/**
 * The Payload CMS origin (§9.8 Phase 5), or null when no CMS is configured.
 *
 * Fails closed to "off" like search and analytics: an unset or malformed
 * `CMS_BASE_URL` must leave the projects pages on their honest empty state
 * instead of taking a whole route down, and `verify:env` is where a
 * half-configured deployment gets reported.
 */
export function getCmsConfig(): { baseUrl: string } | null {
  let cms: DeploymentEnv["cms"];
  try {
    cms = parseCurrentEnv().cms;
  } catch (error) {
    if (error instanceof EnvironmentError) return null;
    throw error;
  }
  return cms;
}

/**
 * The Google place and Places key for the attributed reviews band (§9.8 item
 * 2614), or null when the studio's profile is not configured.
 *
 * Fails closed to "off" like the CMS and the chat CTA: the reviews page must
 * keep rendering when Google is unset, and a bad value is reported by
 * `verify:env` instead of breaking a route. The key is server-only.
 */
export function getGoogleReviewsConfig(): {
  apiKey: string;
  placeId: string;
  baseUrl: string | null;
} | null {
  let googleReviews: DeploymentEnv["googleReviews"];
  try {
    googleReviews = parseCurrentEnv().googleReviews;
  } catch (error) {
    if (error instanceof EnvironmentError) return null;
    throw error;
  }
  return googleReviews;
}

/**
 * The Sentry DSN, or null when error monitoring is off (§9.9).
 *
 * Server-only: the browser posts to `/api/errors`, which forwards through the
 * server SDK, so the ingest credential never reaches a bundle.
 */
export function getSentryDsn(): string | null {
  try {
    return parseCurrentEnv().sentry.dsn;
  } catch (error) {
    if (error instanceof EnvironmentError) return null;
    throw error;
  }
}

/**
 * Strict deployment check: every production requirement is enforced, including
 * the Medusa credentials and the age of the indicative EUR rate.
 *
 * Call this from a deployment script, not from a render path: it reads the
 * clock, which Next.js forbids during prerendering.
 */
export function assertDeploymentConfig(): DeploymentEnv {
  return parseCurrentEnv({ requireMedusa: true, now: new Date() });
}
