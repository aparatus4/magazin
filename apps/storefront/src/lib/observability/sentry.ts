import { sentryDsnProblem, scrubSentryEvent } from "@forma/contracts/observability";

/**
 * Error monitoring for the storefront (§8.6, §9.9).
 *
 * Two properties matter more than the integration itself:
 *
 * 1. **It is gated on a real DSN.** With no DSN — which is the state of this
 *    checkout until the owner creates the Sentry project — `resolveSentryDsn`
 *    returns null, the SDK is never imported, nothing is sent and the page
 *    behaves exactly as before. A placeholder is not configured; the shared
 *    `sentryDsnProblem` rule is what decides, so Medusa and the storefront agree.
 * 2. **One scrubber, two sinks.** Every event passes through
 *    `scrubSentryEvent` from `@forma/contracts/observability`, the same list the
 *    log lines use. Sentry v11 collects cookies, request/response bodies, query
 *    parameters and local variable values by default, so the collection options
 *    are closed too — the scrubber is the second line, not the only one.
 *
 * Kept free of `server-only` and of Next imports: the server instrumentation,
 * the `/api/errors` route and `node --test` all import this module.
 */

/**
 * Why a raw DSN value cannot be used, or null when it can.
 *
 * `requireHttps` is a deployment rule, not a shape rule: production must not
 * ship error context over plain http, while a development checkout may point at
 * a local self-hosted instance.
 */
export function sentryDsnFromValue(
  value: string | undefined,
  options: { requireHttps?: boolean } = {},
): string | null {
  const problem = sentryDsnProblem(value, options);
  return problem === null ? (value ?? "").trim() : null;
}

/**
 * The configured DSN, or null when error monitoring is off.
 *
 * Server-side only: the browser posts to this site's `/api/errors` and never
 * learns the project's ingest credential. Kept as a value-taking function as well
 * as an env reader so the same rule can be exercised without `process.env`.
 */
export function resolveSentryDsn(
  source: Record<string, string | undefined> = process.env,
): string | null {
  return sentryDsnFromValue(source.SENTRY_DSN, {
    requireHttps: source.NODE_ENV === "production",
  });
}

/** Whether a usable DSN is configured. */
export function isSentryConfigured(
  source: Record<string, string | undefined> = process.env,
): boolean {
  return resolveSentryDsn(source) !== null;
}

/**
 * The init options both runtimes share.
 *
 * Errors only: `tracesSampleRate` is 0 because the performance budget is already
 * measured with a real browser and tracing would be a new cost, not a new
 * answer. `service` splits storefront events from Medusa's in one project.
 */
export function sentryInitOptions(
  dsn: string,
  options: { environment?: string | undefined; service: "storefront" } = {
    service: "storefront",
  },
): Record<string, unknown> {
  return {
    dsn,
    environment:
      options.environment?.trim() || process.env.NODE_ENV || "development",
    tracesSampleRate: 0,
    attachStacktrace: true,
    initialScope: { tags: { service: options.service } },
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      stackFrameVariables: false,
      databaseQueryData: false,
      queues: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
    },
    beforeSend: (event: unknown) => scrubSentryEvent(event),
    beforeBreadcrumb: (breadcrumb: unknown) => scrubSentryEvent(breadcrumb),
  };
}
