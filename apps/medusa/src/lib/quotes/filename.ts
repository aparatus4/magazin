/**
 * Sanitised display name for a customer's model file (§9.7 item 2563).
 *
 * The stored name is a label, never a path: directory components and control
 * characters are dropped here, and the object key is generated independently
 * (`lib/quotes/upload-keys.ts`). Refusing an empty result keeps a customer from
 * storing a nameless row.
 */
export function sanitizeDisplayFilename(raw: string): string {
  const leaf = raw.split(/[\\/]/).pop() ?? ""
  // eslint-disable-next-line no-control-regex
  const cleaned = leaf.replace(/[\u0000-\u001f\u007f]/g, "").trim()
  if (!cleaned) throw new Error("INVALID_FILENAME")
  return cleaned.slice(0, 180)
}
