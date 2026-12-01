/**
 * Structured, deliberately boring logging.
 *
 * Invariant I9 (PLAN.md §8.7.0): signed URLs, object keys, tokens, filenames,
 * and EXIF never reach a log sink. This module makes that hard to get wrong —
 * only primitives are serialized, long strings are truncated, and anything that
 * looks like a URL/signature/credential is replaced with a marker.
 */

export type LogFields = Record<string, string | number | boolean | null | undefined>

const LONG_STRING_LIMIT = 160
const SUSPICIOUS = /(X-Amz-|Signature=|Bearer\s|secret|token|password|https?:\/\/|whsec_|sk_)/i

function sanitizeValue(value: string | number | boolean | null): string | number | boolean | null {
  if (typeof value !== "string") return value
  if (value.length > LONG_STRING_LIMIT) return `${value.slice(0, 16)}…[redacted]`
  if (SUSPICIOUS.test(value)) return "[redacted]"
  return value
}

export function logEvent(level: "info" | "warn" | "error", event: string, fields: LogFields = {}): void {
  const record: Record<string, unknown> = {
    ts: new Date().toISOString(),
    level,
    service: "private-media-worker",
    event,
  }
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue
    record[key] = sanitizeValue(value)
  }

  const line = JSON.stringify(record)
  if (level === "error") console.error(line)
  else if (level === "warn") console.warn(line)
  else console.log(line)
}

/** A short, non-reversible handle for an object identity in logs. */
export function hashPrefix(sha256: string | undefined | null): string | null {
  if (typeof sha256 !== "string" || sha256.length < 12) return null
  return `${sha256.slice(0, 12)}…`
}
