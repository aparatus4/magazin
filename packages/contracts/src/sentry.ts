/**
 * The Sentry DSN rule (§9.9 "Sentry, uptime monitoring, and alerting").
 *
 * A DSN is public by design — it is the ingest endpoint's identifier, not a
 * credential that can read the project — but a placeholder or a truncated copy
 * fails in the worst way: the SDK accepts it, every send answers 200 or is
 * dropped, and the operator believes errors are being collected. So both apps
 * judge the value with this one function, before the SDK is initialised.
 *
 * Shape: `https://<public-key>@<host>[/<path>]/<project-id>`, where the project
 * id is numeric. Self-hosted Sentry usually speaks plain `http://` on a private
 * network, so https is a deployment rule rather than a shape rule.
 *
 * Parsed with a regex rather than the `URL` global: this package is compiled
 * without the DOM lib and without Node types, and it is imported by the edge
 * runtime, the Node runtime and `node --test` — one implementation, no globals.
 */

export const SENTRY_DSN_PLACEHOLDER_PATTERN =
  /(replace[-_ ]?me|replace[-_ ]?with|changeme|placeholder|example\.(?:com|org|net)|your[-_ ]?dsn)/i

const SENTRY_DSN_SHAPE =
  /^(https?):\/\/([^:@/?#\s]{8,})@([^/?#\s:]+)(?::\d+)?(\/[^?#\s]*?)?\/(\d+)$/

export type SentryDsnProblem = "missing" | "placeholder" | "insecure" | "shape" | null

/**
 * Why a DSN cannot be used, or null when it can.
 *
 * `requireHttps` is what a production caller passes: a public deployment must
 * not ship error context over plain http.
 */
export function sentryDsnProblem(
  value: string | undefined,
  options: { requireHttps?: boolean } = {},
): SentryDsnProblem {
  const raw = value?.trim()
  if (!raw) return "missing"
  if (SENTRY_DSN_PLACEHOLDER_PATTERN.test(raw)) return "placeholder"

  const match = SENTRY_DSN_SHAPE.exec(raw)
  if (!match) return "shape"

  const [, protocol, , , , projectId] = match
  if (options.requireHttps && protocol !== "https") return "insecure"
  if (!projectId) return "shape"

  return null
}
