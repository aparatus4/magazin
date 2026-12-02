import type { Logger } from "@medusajs/framework/types"

/**
 * What must never reach a log sink (§8.7.3 J).
 *
 * The plan asks for two things — a pino redact list and a Sentry `beforeSend` —
 * with one list of secrets behind them. This checkout has neither configured
 * yet: Medusa is handed a `Logger` instance in `projectConfig` rather than pino
 * options, and the Sentry SDK is not a dependency. So the list lives here as
 * pure functions and is applied in the one place every Medusa log line passes
 * through: a `Logger` wrapper installed in `medusa-config.ts`.
 *
 * When Sentry is added, its `beforeSend` must run `redactLogValue` over the
 * event before the transport sees it — that is the contract this module exists
 * to keep in one place, not two.
 *
 * The rules are deliberately shape-based, not field-based, because most of these
 * leak through free text (`... presigned https://…?X-Amz-Signature=…`), not
 * through a structured field a JSON redact list could address. Fields a rule
 * cannot see — a customer filename echoed into a message, EXIF, a gift note —
 * are a code-review rule: never interpolate them (I9).
 */

export const REDACTED = "[redacted]"
export const REDACTED_EMAIL = "[email]"

const RULES: ReadonlyArray<readonly [RegExp, string]> = Object.freeze([
  // A presigned URL is a credential: redact the whole thing before the query
  // rules below can leave a readable path behind.
  [/\bhttps?:\/\/[^\s"'<>]*[?&](?:X-Amz|Signature|Expires|AWSAccessKeyId)[^\s"'<>]*/gi, REDACTED],
  // A signature parameter that survived the URL rule (e.g. quoted on its own).
  [/\bX-Amz-(?:Signature|Credential|Security-Token|SignedHeaders)=[^&\s"']+/gi, REDACTED],
  // Authorization / Cookie values, including a bare scheme + token.
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, REDACTED],
  [/\b(?:authorization|cookie|set-cookie)\s*[:=]\s*[^\s,;"']+/gi, REDACTED],
  // Named secrets as key=value (query strings, JSON fragments, `k: v`).
  [
    /\b(client_secret|payment_intent_client_secret|upload_token|access_token|refresh_token|api[_-]?key|secret[_-]?key|password)=([^&\s,;"'}]+)/gi,
    `$1=${REDACTED}`,
  ],
  [
    /"(client_secret|payment_intent_client_secret|upload_token|access_token|refresh_token|api[_-]?key|secret[_-]?key|password)"\s*:\s*"[^"]*"/gi,
    `"$1":"${REDACTED}"`,
  ],
  // Provider key shapes, so a key pasted into a message cannot be recovered.
  [/\b(sk_live_|sk_test_|pk_live_|pk_test_|whsec_|re_|ntn_)[A-Za-z0-9_]{8,}\b/g, REDACTED],
  // The plan says log a hash, never the address; removing it is the honest
  // minimum when no hash is available at the call site.
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, REDACTED_EMAIL],
])

export function redactLogText(value: string): string {
  let out = value
  for (const [pattern, replacement] of RULES) out = out.replace(pattern, replacement)
  return out
}

/** One log argument: strings are scrubbed, errors keep their name only. */
export function redactLogValue(value: unknown): unknown {
  if (typeof value === "string") return redactLogText(value)
  if (value instanceof Error) {
    const copy = new Error(redactLogText(value.message))
    copy.name = value.name
    // A stack can embed the original message; drop it rather than leak.
    copy.stack = undefined
    return copy
  }
  return value
}

/**
 * A `Logger` that scrubs every argument before delegating.
 *
 * Wrapping the instance (rather than configuring pino) is what makes this hold
 * for Medusa's own log lines too, including the ones emitted from inside the
 * framework. Non-function members and return values pass through untouched, so
 * `shouldLog`, `activity` and `success` keep their contracts.
 */
export function createRedactingLogger(base: Logger): Logger {
  return new Proxy(base, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver)
      if (typeof value !== "function") return value
      return (...args: unknown[]) =>
        (value as (...inner: unknown[]) => unknown).apply(target, args.map(redactLogValue))
    },
  }) as Logger
}
