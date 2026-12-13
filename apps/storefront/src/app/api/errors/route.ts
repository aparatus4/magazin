import { parseClientErrorReport } from "@/lib/observability/client-error";
import { captureClientError } from "@/lib/observability/capture";
import { MutationRejectedError } from "@/lib/security/policy";
import { guardMutation } from "@/lib/security/request";

/**
 * The storefront's own browser-error beacon (§8.6, §9.9).
 *
 * The browser posts here instead of to Sentry: no public DSN, no 143 kB chunk,
 * and one scrub before anything leaves the process. The route is deliberately
 * narrow —
 *
 * 1. **Same origin, rate-limited.** A report is a mutation-shaped request from a
 *    page this site served; a foreign origin or a flood is refused, so the
 *    endpoint cannot be used to push arbitrary events into the project.
 * 2. **Strict and bounded.** Exactly four fields, each with a cap; an unknown
 *    key is a `400`, so a caller cannot smuggle a gift note, a filename or a
 *    signed URL into the report as "extra context".
 * 3. **Silent when unconfigured.** With no DSN the answer is `202` and nothing
 *    is sent — the same shape as the analytics beacon, so an unconfigured
 *    checkout never turns a browser error into a second error.
 */
const MAX_BODY_BYTES = 8_192;

const noContent = (status: number, marker: string): Response =>
  new Response(null, { status, headers: { "cache-control": "no-store", "x-errors": marker } });

export async function POST(request: Request): Promise<Response> {
  try {
    await guardMutation("errors:report");
  } catch (error) {
    const code = error instanceof MutationRejectedError ? error.code : "rejected";
    return noContent(code === "rate_limited" ? 429 : 403, code);
  }

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    return noContent(413, "too-large");
  }

  let raw: string;
  try {
    raw = await request.text();
  } catch {
    return noContent(400, "unreadable");
  }
  if (raw.length === 0 || raw.length > MAX_BODY_BYTES) {
    return noContent(raw.length === 0 ? 400 : 413, raw.length === 0 ? "empty" : "too-large");
  }

  let body: unknown;
  try {
    body = JSON.parse(raw) as unknown;
  } catch {
    return noContent(400, "malformed");
  }

  const report = parseClientErrorReport(body);
  if (!report) {
    // The reason only: a rejected body is exactly where customer content sits.
    console.warn("[errors] Browser report refused (shape).");
    return noContent(400, "shape");
  }

  const result = captureClientError(report);
  return noContent(result === "sent" ? 204 : 202, result === "sent" ? "sent" : "off");
}
