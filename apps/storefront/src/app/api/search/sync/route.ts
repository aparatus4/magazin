import { z } from "zod";
import { getRevalidateSecret } from "@/lib/env";
import {
  MIN_SECRET_LENGTH,
  SIGNATURE_HEADER,
  verifySignature,
} from "@/lib/revalidate/signature";
import {
  SearchNotConfiguredError,
  syncCatalogueToSearch,
} from "@/lib/search/sync.server";

/**
 * Signed catalogue → Meilisearch sync (PLAN.md §9.5).
 *
 * Exactly the `/api/revalidate` contract: an HMAC-SHA256 signature over the raw
 * body with `REVALIDATE_SECRET`, so an unauthenticated caller cannot rewrite the
 * index or turn this into a sync-loop. Fails closed when the secret is missing.
 *
 * The body is tiny — it only names the scope — but it is still signed, so a
 * replay of an old signature cannot be confused with a new catalogue version.
 */

const MAX_BODY_BYTES = 1_024;

const syncRequestSchema = z.strictObject({
  scope: z.literal("catalog").default("catalog"),
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

export function GET() {
  return json(405, { error: "method not allowed" });
}

export async function POST(request: Request) {
  const secret = getRevalidateSecret();
  if (!secret || secret.length < MIN_SECRET_LENGTH) {
    return json(503, { error: "search sync is not configured" });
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

  const parsed = syncRequestSchema.safeParse(payload);
  if (!parsed.success) {
    return json(400, {
      error: "invalid request",
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join(".") || "(body)",
        message: issue.message,
      })),
    });
  }

  try {
    const report = await syncCatalogueToSearch();
    return json(200, report);
  } catch (cause) {
    if (cause instanceof SearchNotConfiguredError) {
      return json(503, { error: "search is not configured" });
    }

    console.error("[search] Catalogue sync failed.", cause);
    return json(500, {
      error: "search sync failed",
      // The caller is the operator (signed request), so the message is useful;
      // it never contains credentials.
      detail: cause instanceof Error ? cause.message : "unknown error",
    });
  }
}
