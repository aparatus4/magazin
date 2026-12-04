/**
 * The one redaction list behind every sink (§8.7.3 J, D-38).
 *
 * PLAN.md asks for a pino redact list and a Sentry `beforeSend` sharing one
 * list. Medusa is handed a `Logger` instance rather than pino options, and the
 * storefront's log lines and Sentry events are two more sinks, so the list lives
 * here — in the package both apps already depend on — and every consumer runs
 * these exact functions. A second copy in a second app is the drift this module
 * exists to prevent: one sink would scrub a presigned URL while another printed
 * it.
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
 * Field names whose *value* is a credential whatever it looks like. The text
 * rules would catch most of these, but Sentry events pair them with structure
 * (`request.headers.authorization`), and a value that does not match a shape —
 * a short session id, a cookie without a known prefix — would otherwise ride
 * along untouched.
 */
const SENSITIVE_KEY =
  /(authorization|cookie|password|passwd|secret|token|credential|api[-_]?key|session)/i

/** Depth and size bounds, so a pathological event cannot make `beforeSend` slow. */
const MAX_DEPTH = 8
const MAX_NODES = 10_000

/**
 * The Sentry event scrubber: one `beforeSend` for both apps.
 *
 * Sentry events are only mostly structured — a message, `exception.values[].value`,
 * breadcrumb messages, a request's query string and header values are plain text,
 * which is exactly where a presigned URL or a Stripe key appears. So every string
 * in the event is passed through the same rules as a log line, values under a
 * credential-shaped key are replaced wholesale, and the two fields that carry
 * customer data rather than a credential (`user`, and a request body) are not
 * sent at all: an error report does not need to know who the customer is, and
 * the body may hold a gift note, an address or a payment token.
 *
 * The input is not mutated; `beforeSend` calls this and sends the result.
 */
export function scrubSentryEvent<T>(event: T): T {
  if (!event || typeof event !== "object") return event

  const budget = { nodes: MAX_NODES }
  const scrubbed = scrubNode(event, 0, budget)
  if (scrubbed && typeof scrubbed === "object" && !Array.isArray(scrubbed)) {
    const root = scrubbed as Record<string, unknown>
    const request = root.request
    if (request && typeof request === "object" && !Array.isArray(request)) {
      // A request body and cookie jar are customer content, not error context.
      delete (request as Record<string, unknown>).data
    }
  }
  return scrubbed as T
}

function scrubNode(value: unknown, depth: number, budget: { nodes: number }): unknown {
  budget.nodes -= 1
  if (budget.nodes < 0) return REDACTED
  if (typeof value === "string") return redactLogText(value)
  if (value === null || typeof value !== "object") return value
  if (depth >= MAX_DEPTH) return REDACTED

  if (Array.isArray(value)) {
    return value.map((entry) => scrubNode(entry, depth + 1, budget))
  }

  if (value instanceof Error) {
    // Not normally present in a Sentry event, but a breadcrumb or `extra` can
    // carry one; keep the type and the scrubbed message, drop the stack.
    return { type: value.name, value: redactLogText(value.message) }
  }

  const out: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY.test(key)) {
      out[key] = REDACTED
      continue
    }
    // The event's visitor identity is never error context: `user` carries an id,
    // an email and an address in Sentry's own shape.
    if (depth === 0 && key === "user") {
      out[key] = REDACTED
      continue
    }
    out[key] = scrubNode(entry, depth + 1, budget)
  }
  return out
}
