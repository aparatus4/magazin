import * as Sentry from "@sentry/node"

import { scrubSentryEvent, sentryDsnProblem } from "@forma/contracts/observability"

import type { LoggedError } from "../security/redact"

/**
 * Error reporting for the Medusa backend (§8.6, §9.9).
 *
 * Gated on `SENTRY_DSN`: with no DSN the SDK is never initialised, nothing is
 * sent and no code path changes — the checkout with no Sentry project behaves
 * exactly like one before this existed, which is what lets the wiring land
 * before the owner creates the project.
 *
 * The capture path is the logger, not a second set of try/catch blocks. Medusa
 * resolves the container logger inside its own error handler, so every 5xx it
 * answers — a route throw, a workflow failure, a provider error — is logged
 * through the instance `medusa-config.ts` installs. That wrapper forwards each
 * `error`/`panic` line here, and `beforeSend` scrubs it with the same rules as
 * the log line, so a presigned URL or a Stripe key cannot reach the collector.
 */

export interface SentryEnv {
  [key: string]: unknown
  SENTRY_DSN?: string | undefined
  SENTRY_ENVIRONMENT?: string | undefined
  NODE_ENV?: string | undefined
}

/** Whether a usable DSN is present. A placeholder is not configured. */
export function isSentryConfigured(env: SentryEnv = process.env): boolean {
  return sentryDsnProblem(env.SENTRY_DSN) === null
}

/**
 * Initialises the node SDK once. Returns true when a client is live.
 *
 * Errors only: `tracesSampleRate` is 0 because tracing is a cost the shop has
 * not asked for and the page budgets are already measured with a real browser.
 * `dataCollection` is closed on every default that carries customer content —
 * Sentry v11 collects cookies, request/response bodies, URLs' query parameters
 * and local variable values in stack frames by default — and the event scrubber
 * drops the `user` scope as a second line of defence. An error report does not
 * need to know who the customer is.
 */
export function initSentry(env: SentryEnv = process.env): boolean {
  if (Sentry.getClient()) return true

  if (sentryDsnProblem(env.SENTRY_DSN) !== null) return false

  try {
    Sentry.init({
      dsn: (env.SENTRY_DSN ?? "").trim(),
      environment: env.SENTRY_ENVIRONMENT?.trim() || env.NODE_ENV || "development",
      tracesSampleRate: 0,
      attachStacktrace: true,
      initialScope: { tags: { service: "medusa" } },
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
      beforeSend: (event) => scrubSentryEvent(event),
      beforeBreadcrumb: (breadcrumb) => scrubSentryEvent(breadcrumb),
    })
    return true
  } catch {
    // A malformed DSN or a blocked transport must not stop the API from booting,
    // but silence would look like a healthy project — say it once.
    console.warn("[sentry] SENTRY_DSN is set but the SDK failed to initialise; no errors are reported")
    return false
  }
}

/**
 * Forwards one logged error to Sentry, if a client is live.
 *
 * The arguments are the originals the logger received: the stack is what makes
 * the report useful, and `beforeSend` is where every string gets scrubbed. A
 * string-only error becomes a message event; anything carrying an `Error` keeps
 * its stack and the message joins it as context.
 */
export function captureLoggedError(entry: LoggedError): void {
  if (!Sentry.getClient()) return

  const error = entry.args.find((arg): arg is Error => arg instanceof Error)
  const text = entry.args
    .filter((arg): arg is string => typeof arg === "string")
    .join(" ")
    .trim()

  try {
    if (error) {
      Sentry.captureException(error, text ? { extra: { message: text } } : undefined)
    } else {
      Sentry.captureMessage(text || "Medusa logged an error without a message", "error")
    }
  } catch {
    // Reporting must never break the request that was already failing.
  }
}
