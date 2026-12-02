import { NextResponse } from "next/server";
import { fetchGalleryThumbnailUrl } from "@/lib/commissions/api";
import { isPublicAssetId } from "@/lib/commissions/policy";

/**
 * GET /api/gallery/:asset_id
 *
 * The public thumbnail resolver (D-36's signed-redirect branch, D-39.12). A
 * published work is shown with a plain `<img>` pointing here; this handler asks
 * Medusa to mint a 300 s signed GET of the published derivative and answers a
 * `302` to it with no body. Proofs and models keep the byte proxy — a signed
 * redirect exists for the one case where a shared cache may hold the URL.
 *
 * The browser sends an opaque uuid and nothing else. No owner, commission id,
 * object key, bucket or filename is accepted or echoed, and a refusal carries
 * the same coded body Medusa's own route answers with:
 *
 * - unknown, unpublished, withdrawn, tombstoned or non-available: 404
 *   `ASSET_NOT_FOUND`, so the id space cannot be probed through the gallery;
 * - a deployment with no private storage: 503 `MEDIA_NOT_CONFIGURED`, the D-33
 *   rule that never names an env variable.
 *
 * The redirect is cacheable for a minute because the destination is signed for
 * five; a stale `Location` therefore outlives its signature only if a client
 * holds it for more than four minutes, which is a broken image, not a leak. The
 * `no-referrer` policy keeps the signed URL out of any downstream `Referer`.
 */

const REDIRECT_CACHE_CONTROL = "public, max-age=60, stale-while-revalidate=60";

const REFUSAL_HEADERS = {
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
} as const;

function refusal(status: 404 | 503, code: string) {
  const body =
    status === 503
      ? { type: "service_unavailable", code, message: code }
      : { type: "not_found", code, message: code };

  return NextResponse.json(body, { status, headers: REFUSAL_HEADERS });
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ asset_id: string }> },
) {
  const { asset_id: assetId } = await params;

  // The same policy the private proxy uses: a uuid, or nothing.
  if (!isPublicAssetId(assetId)) {
    return refusal(404, "ASSET_NOT_FOUND");
  }

  const result = await fetchGalleryThumbnailUrl(assetId);

  if (!result.ok) {
    if (
      result.failure.status === 503 ||
      result.failure.code === "MEDIA_NOT_CONFIGURED"
    ) {
      return refusal(503, "MEDIA_NOT_CONFIGURED");
    }
    // A timeout or an unexpected answer is indistinguishable from a missing
    // work: the gallery is public, so there is no state to protect by saying
    // more than "not here".
    return refusal(404, "ASSET_NOT_FOUND");
  }

  return new NextResponse(null, {
    status: 302,
    headers: {
      location: result.data.url,
      "cache-control": REDIRECT_CACHE_CONTROL,
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  });
}
