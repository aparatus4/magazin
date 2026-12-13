import { NextResponse } from "next/server";
import { getCustomerSession } from "@/lib/auth/session";
import { fetchCommissionAssetContent } from "@/lib/commissions/api";
import { isPrivateAssetModule, isPublicAssetId } from "@/lib/commissions/policy";

/**
 * GET /api/private/:module/:asset_id
 *
 * The customer-facing private asset resolver (§8.7.3 C, D-1 hybrid). This is the
 * only URL a browser ever receives for a portrait proof or a model: the bytes
 * are proxied through here and Medusa's private storage credentials never leave
 * the backend.
 *
 * What the caller may send is an opaque **public** asset id and a module name —
 * nothing else. No bucket, object key, parent id or filename is accepted, and the
 * module is an allowlist (`PRIVATE_ASSET_MODULES`), so an unknown path segment
 * is a 404 rather than a free-form upstream path.
 *
 * Refusals are uniform: an unknown id, a foreign asset, a dangling link, an asset
 * still in quarantine and one retired by retention all answer the same coded 404
 * body. `401` means "sign in", `503` means this deployment has no private
 * storage — both are stated rather than disguised, and neither leaks an id.
 */

const NO_STORE_HEADERS = {
  "cache-control": "private, no-store, max-age=0",
  pragma: "no-cache",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
} as const;

function refusal(status: 401 | 404 | 503, code: string) {
  return NextResponse.json({ code }, { status, headers: NO_STORE_HEADERS });
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ module: string; asset_id: string }> },
) {
  const { module, asset_id: assetId } = await params;

  if (!isPrivateAssetModule(module) || !isPublicAssetId(assetId)) {
    return refusal(404, "ASSET_NOT_FOUND");
  }

  const session = await getCustomerSession();
  if (!session) {
    return refusal(401, "AUTHENTICATION_REQUIRED");
  }

  const result = await fetchCommissionAssetContent(session.token, assetId);

  if (!result.ok) {
    // 0 is a network/timeout failure: it is not the caller's fault, but a 5xx
    // page for an <img> is noise — Medusa's own 4xx/503 vocabulary survives.
    const status: 401 | 404 | 503 =
      result.failure.status === 401
        ? 401
        : result.failure.status === 503
          ? 503
          : 404;
    const code =
      status === 401
        ? "AUTHENTICATION_REQUIRED"
        : status === 503
          ? "MEDIA_NOT_CONFIGURED"
          : "ASSET_NOT_FOUND";
    return refusal(status, code);
  }

  return new NextResponse(result.body, {
    status: 200,
    headers: {
      ...NO_STORE_HEADERS,
      "content-type": result.contentType,
      "content-disposition": "inline",
      "cross-origin-resource-policy": "same-origin",
      ...(result.byteSize === null
        ? {}
        : { "content-length": String(result.byteSize) }),
    },
  });
}
