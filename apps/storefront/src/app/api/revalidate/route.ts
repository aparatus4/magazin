import { revalidateTag } from "next/cache";
import { collectCmsTags } from "@forma/contracts/cms";
import { getRevalidateSecret } from "@/lib/env";
import { collectTags } from "@/lib/medusa/cache-tags";
import { revalidateRequestSchema } from "@/lib/revalidate/schema";
import { SIGNATURE_HEADER, MIN_SECRET_LENGTH, verifySignature } from "@/lib/revalidate/signature";

/**
 * Signature-verified cache invalidation for Medusa catalogue data.
 *
 * Only this route may clear catalogue cache entries; pages never invalidate
 * themselves. The body is signed with HMAC-SHA256 over the exact bytes received
 * (`x-forma-signature: sha256=<hex>`), so an unauthenticated caller cannot force
 * a revalidation stampede or poison what a tag refers to.
 *
 * Fails closed: without a configured secret every request is rejected, rather
 * than falling back to an unauthenticated path.
 *
 * No `runtime`/`dynamic` segment config here: both are rejected when
 * `cacheComponents` is enabled, and a POST handler is dynamic anyway.
 */

const MAX_BODY_BYTES = 8_192;

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

export function GET() {
  return json(405, { error: "method not allowed" });
}

export async function POST(request: Request) {
  const secret = getRevalidateSecret() ?? "";

  if (secret.length < MIN_SECRET_LENGTH) {
    return json(503, { error: "revalidation is not configured" });
  }

  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    return json(413, { error: "body too large" });
  }

  const rawBody = await request.text();
  if (rawBody.length > MAX_BODY_BYTES) {
    return json(413, { error: "body too large" });
  }

  if (!verifySignature(rawBody, request.headers.get(SIGNATURE_HEADER), secret)) {
    return json(401, { error: "invalid signature" });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return json(400, { error: "body must be JSON" });
  }

  const parsed = revalidateRequestSchema.safeParse(payload);
  if (!parsed.success) {
    return json(400, {
      error: "invalid request",
      // Field paths only: no values echoed back.
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join(".") || "(body)",
        message: issue.message,
      })),
    });
  }

  let tags: string[];
  try {
    tags = [...new Set([...collectTags(parsed.data), ...collectCmsTags(parsed.data.content)])];
  } catch {
    return json(400, { error: "invalid handle" });
  }

  // "max" = stale-while-revalidate: the next request is served the old entry
  // and refreshes in the background, so a re-seed cannot stampede the Store API.
  for (const tag of tags) {
    revalidateTag(tag, "max");
  }

  return json(200, { revalidated: tags });
}
