import type { Logger } from "@medusajs/framework/types"

import {
  REDACTED,
  REDACTED_EMAIL,
  redactLogText,
  redactLogValue,
} from "@forma/contracts/observability"

/**
 * What must never reach a log sink or an error report (§8.7.3 J, D-38).
 *
 * The rules themselves live in `@forma/contracts/observability` and are shared
 * with the storefront, because every sink has to scrub with the same list — the
 * Medusa logger here, and both apps' Sentry `beforeSend`. This file is the Medusa
 * half: it re-exports those functions for the existing imports and wraps the
 * `Logger` instance Medusa is handed (it does not accept pino options), so every
 * line — including the framework's own — passes through the filter.
 *
 * The rules are shape-based, not field-based, because most of these leak through
 * free text (`... presigned https://…?X-Amz-Signature=…`). Fields a rule cannot
 * see — a customer filename echoed into a message, EXIF, a gift note — are a
 * code-review rule: never interpolate them (I9).
 */

export { REDACTED, REDACTED_EMAIL, redactLogText, redactLogValue }

/** What the logger hands an error reporter, before the sink scrubs it again. */
export interface LoggedError {
  level: "error" | "panic"
  args: unknown[]
}

export interface RedactingLoggerOptions {
  /**
   * Called for every `error`/`panic` line, with the **original** arguments: an
   * error reporter needs the stack the logger itself drops, and Sentry's
   * `beforeSend` is the boundary that scrubs it. Never called for other levels.
   * A reporter that throws is swallowed — monitoring must not break a request.
   */
  onError?: (entry: LoggedError) => void
}

/**
 * A `Logger` that scrubs every argument before delegating.
 *
 * Wrapping the instance (rather than configuring pino) is what makes this hold
 * for Medusa's own log lines too, including the ones emitted from inside the
 * framework: its error handler logs every 5xx through the container's logger,
 * which is this wrapper. Non-function members and return values pass through
 * untouched, so `shouldLog`, `activity` and `success` keep their contracts.
 */
export function createRedactingLogger(
  base: Logger,
  options: RedactingLoggerOptions = {},
): Logger {
  return new Proxy(base, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver)
      if (typeof value !== "function") return value

      return (...args: unknown[]) => {
        if ((property === "error" || property === "panic") && options.onError) {
          try {
            options.onError({ level: property, args })
          } catch {
            // A reporter must never take the request down with it.
          }
        }
        return (value as (...inner: unknown[]) => unknown).apply(target, args.map(redactLogValue))
      }
    },
  }) as Logger
}
