import * as Sentry from "@sentry/nextjs";

import { resolveSentryDsn, sentryInitOptions } from "@/lib/observability/sentry";

/**
 * Server-side error monitoring (§8.6, §9.9).
 *
 * Next calls `register()` once per server instance, before any request is
 * handled. The SDK is initialised only when a real DSN is configured; without
 * one `Sentry.init` is never called, so a checkout with no Sentry project sends
 * nothing and behaves exactly as before.
 *
 * `onRequestError` is Next's own capture point: every error thrown while
 * rendering a Server Component, running a Route Handler or executing a Server
 * Action reaches it, including the ones React has wrapped (the `digest` on the
 * error is preserved by the SDK). That is the coverage this app needs, because
 * its page views and funnels already run on the server rather than in the
 * browser.
 */
export async function register(): Promise<void> {
  const dsn = resolveSentryDsn();
  if (!dsn) return;

  try {
    Sentry.init(
      sentryInitOptions(dsn, { service: "storefront" }) as Parameters<
        typeof Sentry.init
      >[0],
    );
  } catch {
    // Boot must not depend on monitoring, but a configured DSN that cannot
    // initialise has to be visible: silence would look like a healthy project.
    console.warn("[sentry] SENTRY_DSN is set but the SDK failed to initialise");
  }
}

/**
 * Forwarded straight through: the SDK no-ops when no client exists, so the
 * export is harmless in the unconfigured state and every string is scrubbed by
 * the shared `beforeSend`.
 */
export const onRequestError = Sentry.captureRequestError;
