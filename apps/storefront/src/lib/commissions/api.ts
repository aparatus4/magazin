import "server-only";
import {
  CommissionAssetDtoSchema,
  CommissionDtoSchema,
  CommissionSummaryDtoSchema,
  CommissionUploadIntentSchema,
  type CommissionAssetDto,
  type CommissionDto,
  type CommissionSummaryDto,
  type CommissionUploadIntent,
} from "@forma/contracts/commission";
import { z } from "zod";
import { getMedusaEnv } from "../env";
import {
  ACCEPTED_UPLOAD_TYPES,
  isAcceptedUploadType,
  isCommissionId,
  isPublicAssetId,
  MAX_UPLOAD_BYTES,
} from "./policy";

/**
 * The one place the storefront speaks to the commission Store API.
 *
 * The customer JWT lives in an HttpOnly cookie, so no browser can call these
 * routes directly: every read and every mutation goes through the server, which
 * attaches the bearer token here. That is also why this module is `server-only`
 * — importing it from a Client Component is a build error rather than a runtime
 * leak of the request shape.
 *
 * Responses are parsed with the shared contract schemas. Medusa answering with
 * an unexpected shape is a failure here, not a half-rendered page.
 */

/** A Medusa call that will not hang a render: the pages are request-scoped. */
const COMMISSION_API_TIMEOUT_MS = 8_000;

/** A private image is read on demand, not during a render: shorter is fine. */
const COMMISSION_ASSET_TIMEOUT_MS = 10_000;

export type CommissionApiFailure = {
  /** HTTP status, or 0 for a network/timeout failure. */
  status: number;
  /** Stable code from `{ type, code, message }`, when Medusa sent one. */
  code: string | null;
};

export type CommissionApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; failure: CommissionApiFailure };

const ErrorBodySchema = z.object({
  type: z.string().optional(),
  code: z.string().optional(),
  message: z.string().optional(),
});

const ListResponseSchema = z.object({
  commissions: z.array(CommissionSummaryDtoSchema),
  count: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
});

const DetailResponseSchema = z.object({ commission: CommissionDtoSchema });

const UploadIntentResponseSchema = z.object({
  asset: CommissionAssetDtoSchema,
  upload_intent: CommissionUploadIntentSchema,
});

const FinalizeResponseSchema = z.object({
  asset: CommissionAssetDtoSchema,
  already_finalized: z.boolean(),
  job_id: z.string().nullable(),
});

/**
 * The customer's "delete on request" answer (§9.6 item 2357): the full
 * commission after the tombstone, so the page re-renders from one round trip.
 */
const DeleteAssetResponseSchema = z.object({
  commission: CommissionDtoSchema,
  deleted_asset_id: z.string(),
  objects_removed: z.number().int().nonnegative(),
  already_deleted: z.boolean(),
});

/**
 * One published work in the public gallery (D-39.11).
 *
 * Deliberately narrower than an asset DTO: no owner, no commission id, no key,
 * no filename, no consent version. `z.object` strips anything Medusa adds, so a
 * field that should not be public cannot reach the page even accidentally.
 */
const GalleryItemSchema = z.object({
  public_asset_id: z.string(),
  display_name: z.string().nullable().optional(),
  // ISO-8601 by contract; carried, not rendered here, so a formatting drift
  // cannot empty the public page.
  published_at: z.string().min(1),
  role: z.string(),
  content_type: z.string(),
});

/**
 * The list envelope is not pinned by the contract text, so either spelling the
 * Store API may choose is accepted; anything else is a refusal, never a guess.
 */
const GalleryListResponseSchema = z.object({
  items: z.array(GalleryItemSchema).optional(),
  gallery: z.array(GalleryItemSchema).optional(),
  count: z.number().int().nonnegative().optional(),
});

/** `{ url, expires_at, content_type }` from D-39.12. */
const GalleryThumbnailResponseSchema = z.object({
  url: z.string().min(1),
  expires_at: z.string().min(1),
  content_type: z.string().min(1),
});

/**
 * A withdrawal answers the re-rendered commission; the fields are optional
 * because D-39.8 fixes only the 2xx + idempotency, and the action revalidates
 * the page rather than trusting this body.
 */
const WithdrawMarketingConsentResponseSchema = z.object({
  commission: CommissionDtoSchema.optional(),
  already_private: z.boolean().optional(),
});

/** `ChargeCheckoutResult` from `apps/medusa/src/lib/commissions/charge-checkout.ts`. */
const CheckoutResponseSchema = z.object({
  checkout: z.object({
    charge_id: z.string().nullable(),
    cart_id: z.string().nullable(),
    payment_collection_id: z.string().nullable(),
    payment_session_id: z.string().nullable(),
    client_secret: z.string().nullable(),
    amount_minor: z.number().int(),
    currency_code: z.string(),
    created: z.boolean(),
    reason: z.enum(["CREATED", "REPLAY", "NO_BALANCE_DUE"]),
  }),
});

/** `{ cleared }` from the analytics consent withdrawal (D-42). */
const AnalyticsWithdrawResponseSchema = z.object({
  cleared: z.number().int().nonnegative(),
});

export type CommissionCheckout = z.infer<typeof CheckoutResponseSchema>["checkout"];

async function failureFrom(response: Response): Promise<CommissionApiFailure> {
  // Never log or surface the body: it can carry an upstream detail. The caller
  // maps `code` to copy.
  try {
    const parsed = ErrorBodySchema.safeParse(await response.json());
    const code = parsed.success ? (parsed.data.code ?? null) : null;
    return { status: response.status, code };
  } catch {
    return { status: response.status, code: null };
  }
}

/**
 * A success body, read without trusting it.
 *
 * `response.json()` on a 200 with an empty or non-JSON body throws out of the
 * helper, which would turn a refusal into a 500 on the page. The contract has
 * one bodyless case (a `204` withdrawal), so an empty body reads as `{}` and the
 * caller's schema decides whether that is enough.
 */
async function readJsonBody(response: Response): Promise<unknown> {
  try {
    const text = await response.text();
    if (text.trim().length === 0) return {};
    return JSON.parse(text) as unknown;
  } catch {
    return {};
  }
}

async function request<T>(
  schema: z.ZodType<T>,
  path: string,
  token: string,
  init: { method: "GET" | "POST" | "DELETE"; body?: unknown } = { method: "GET" },
): Promise<CommissionApiResult<T>> {
  // A deployment without Medusa credentials must surface as an unreachable
  // backend, not as a thrown error inside a render or a Server Action: every
  // caller already knows how to render `status: 0`.
  let baseUrl: string;
  let publishableKey: string;
  try {
    ({ baseUrl, publishableKey } = getMedusaEnv());
  } catch {
    console.warn(`[commissions] ${init.method} ${path} skipped: Medusa is not configured.`);
    return { ok: false, failure: { status: 0, code: null } };
  }

  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method: init.method,
      headers: {
        "content-type": "application/json",
        "x-publishable-api-key": publishableKey,
        authorization: `Bearer ${token}`,
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      // Customer and commission reads are the `no-store` half of D-17.
      cache: "no-store",
      signal: AbortSignal.timeout(COMMISSION_API_TIMEOUT_MS),
    });
  } catch (error) {
    console.warn(
      `[commissions] ${init.method} ${path} failed: ${error instanceof Error ? error.name : "unknown"}`,
    );
    return { ok: false, failure: { status: 0, code: null } };
  }

  if (!response.ok) {
    return { ok: false, failure: await failureFrom(response) };
  }

  const parsed = schema.safeParse(await readJsonBody(response));
  if (!parsed.success) {
    console.warn(`[commissions] ${init.method} ${path} answered an unexpected shape.`);
    return { ok: false, failure: { status: response.status, code: "UNEXPECTED_RESPONSE" } };
  }

  return { ok: true, data: parsed.data };
}

/**
 * A public read: the publishable key and nothing else.
 *
 * The gallery is anonymous (D-39.11), so no bearer token, no cookie and no
 * customer id is sent; a shared cache key must not depend on a session that the
 * data does not. `cache` is left to the caller because the same call is used
 * twice — inside the cached page read and in the request-time thumbnail route.
 */
async function requestPublic<T>(
  schema: z.ZodType<T>,
  path: string,
  cache: RequestCache | undefined,
): Promise<CommissionApiResult<T>> {
  // `getMedusaEnv` throws when this deployment has no Medusa credentials. The
  // public page must degrade to its honest empty state rather than a 500, so an
  // unconfigured storefront reads as an unreachable backend here.
  let baseUrl: string;
  let publishableKey: string;
  try {
    ({ baseUrl, publishableKey } = getMedusaEnv());
  } catch {
    console.warn("[commissions] public read skipped: Medusa is not configured.");
    return { ok: false, failure: { status: 0, code: null } };
  }

  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      headers: {
        accept: "application/json",
        "x-publishable-api-key": publishableKey,
      },
      ...(cache ? { cache } : {}),
      signal: AbortSignal.timeout(COMMISSION_API_TIMEOUT_MS),
    });
  } catch (error) {
    console.warn(
      `[commissions] public GET ${path} failed: ${error instanceof Error ? error.name : "unknown"}`,
    );
    return { ok: false, failure: { status: 0, code: null } };
  }

  if (!response.ok) {
    return { ok: false, failure: await failureFrom(response) };
  }

  const parsed = schema.safeParse(await readJsonBody(response));
  if (!parsed.success) {
    console.warn(`[commissions] public GET ${path} answered an unexpected shape.`);
    return { ok: false, failure: { status: response.status, code: "UNEXPECTED_RESPONSE" } };
  }

  return { ok: true, data: parsed.data };
}

/** Ids are opaque, but they become path segments: refused by `isCommissionId`. */
export async function listCommissions(
  token: string,
  input: { limit?: number; offset?: number } = {},
): Promise<CommissionApiResult<{ commissions: CommissionSummaryDto[]; count: number }>> {
  const query = new URLSearchParams();
  if (input.limit) query.set("limit", String(input.limit));
  if (input.offset) query.set("offset", String(input.offset));
  const suffix = query.size > 0 ? `?${query.toString()}` : "";

  const result = await request(
    ListResponseSchema,
    `/store/custom/commissions${suffix}`,
    token,
  );
  if (!result.ok) return result;

  return {
    ok: true,
    data: { commissions: result.data.commissions, count: result.data.count },
  };
}

export async function getCommission(
  token: string,
  id: string,
): Promise<CommissionApiResult<{ commission: CommissionDto }>> {
  if (!isCommissionId(id)) {
    return { ok: false, failure: { status: 404, code: "COMMISSION_NOT_FOUND" } };
  }
  return request(DetailResponseSchema, `/store/custom/commissions/${id}`, token);
}

export async function createCommission(
  token: string,
  input: unknown,
): Promise<CommissionApiResult<{ commission: CommissionDto }>> {
  return request(DetailResponseSchema, "/store/custom/commissions", token, {
    method: "POST",
    body: input,
  });
}

export async function createUploadIntent(
  token: string,
  id: string,
  input: unknown,
): Promise<CommissionApiResult<{ asset: CommissionAssetDto; intent: CommissionUploadIntent }>> {
  if (!isCommissionId(id)) {
    return { ok: false, failure: { status: 404, code: "COMMISSION_NOT_FOUND" } };
  }

  const result = await request(
    UploadIntentResponseSchema,
    `/store/custom/commissions/${id}/assets/upload-intents`,
    token,
    { method: "POST", body: input },
  );
  if (!result.ok) return result;

  return { ok: true, data: { asset: result.data.asset, intent: result.data.upload_intent } };
}

export async function finalizeUpload(
  token: string,
  id: string,
  assetId: string,
  input: { claimed_byte_size: number; client_sha256_claim?: string },
): Promise<CommissionApiResult<{ asset: CommissionAssetDto; alreadyFinalized: boolean }>> {
  if (!isCommissionId(id) || !isCommissionId(assetId)) {
    return { ok: false, failure: { status: 404, code: "ASSET_NOT_FOUND" } };
  }

  const result = await request(
    FinalizeResponseSchema,
    `/store/custom/commissions/${id}/assets/${assetId}/finalize`,
    token,
    { method: "POST", body: input },
  );
  if (!result.ok) return result;

  return {
    ok: true,
    data: { asset: result.data.asset, alreadyFinalized: result.data.already_finalized },
  };
}

/**
 * The bytes of one private asset, for the `/api/private/...` proxy (D-1 hybrid).
 *
 * Separate from `request()` because the response is not JSON: it is the object
 * itself. The MIME type is re-checked here against the same raster allowlist the
 * upload accepts, so a compromised or misconfigured upstream cannot make this
 * server emit `text/html` — the header the guard exists to prevent.
 *
 * The body is streamed through rather than buffered: Medusa has already bounded
 * the object by the size finalize measured, and buffering a second copy would
 * double the memory per concurrent viewer for no security gain.
 */
export type CommissionAssetContent =
  | {
      ok: true;
      body: ReadableStream<Uint8Array>;
      contentType: (typeof ACCEPTED_UPLOAD_TYPES)[number];
      byteSize: number | null;
    }
  | { ok: false; failure: CommissionApiFailure };

export async function fetchCommissionAssetContent(
  token: string,
  publicAssetId: string,
): Promise<CommissionAssetContent> {
  if (!isPublicAssetId(publicAssetId)) {
    return { ok: false, failure: { status: 404, code: "ASSET_NOT_FOUND" } };
  }

  const { baseUrl, publishableKey } = getMedusaEnv();
  const path = `/store/custom/commissions/assets/${encodeURIComponent(publicAssetId)}/content`;

  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      headers: {
        "x-publishable-api-key": publishableKey,
        authorization: `Bearer ${token}`,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(COMMISSION_ASSET_TIMEOUT_MS),
    });
  } catch (error) {
    console.warn(
      `[commissions] asset read failed: ${error instanceof Error ? error.name : "unknown"}`,
    );
    return { ok: false, failure: { status: 0, code: null } };
  }

  if (!response.ok || !response.body) {
    return { ok: false, failure: await failureFrom(response) };
  }

  const contentType = (response.headers.get("content-type") ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (!isAcceptedUploadType(contentType)) {
    // Drain nothing: the body is discarded with the response.
    return { ok: false, failure: { status: 502, code: "UNSUPPORTED_MEDIA_TYPE" } };
  }

  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_UPLOAD_BYTES) {
    return { ok: false, failure: { status: 502, code: "ASSET_TOO_LARGE" } };
  }

  return {
    ok: true,
    body: response.body as ReadableStream<Uint8Array>,
    contentType: contentType as (typeof ACCEPTED_UPLOAD_TYPES)[number],
    byteSize: Number.isFinite(declared) ? declared : null,
  };
}

export async function approveProof(
  token: string,
  id: string,
  input: { expected_aggregate_version: number; proof_revision: number },
): Promise<CommissionApiResult<{ commission: CommissionDto }>> {
  if (!isCommissionId(id)) {
    return { ok: false, failure: { status: 404, code: "COMMISSION_NOT_FOUND" } };
  }
  return request(DetailResponseSchema, `/store/custom/commissions/${id}/proof/approval`, token, {
    method: "POST",
    body: input,
  });
}

export async function requestProofChanges(
  token: string,
  id: string,
  input: { expected_aggregate_version: number; proof_revision: number; message: string },
): Promise<CommissionApiResult<{ commission: CommissionDto }>> {
  if (!isCommissionId(id)) {
    return { ok: false, failure: { status: 404, code: "COMMISSION_NOT_FOUND" } };
  }
  return request(DetailResponseSchema, `/store/custom/commissions/${id}/proof/changes`, token, {
    method: "POST",
    body: input,
  });
}

export async function deleteCommissionAsset(
  token: string,
  id: string,
  assetId: string,
): Promise<
  CommissionApiResult<{
    commission: CommissionDto;
    deletedAssetId: string;
    alreadyDeleted: boolean;
  }>
> {
  if (!isCommissionId(id) || !isCommissionId(assetId)) {
    return { ok: false, failure: { status: 404, code: "ASSET_NOT_FOUND" } };
  }

  const result = await request(
    DeleteAssetResponseSchema,
    `/store/custom/commissions/${id}/assets/${assetId}`,
    token,
    { method: "DELETE" },
  );
  if (!result.ok) return result;

  return {
    ok: true,
    data: {
      commission: result.data.commission,
      deletedAssetId: result.data.deleted_asset_id,
      alreadyDeleted: result.data.already_deleted,
    },
  };
}

export async function startCommissionCheckout(
  token: string,
  id: string,
  purpose: "deposit" | "balance",
): Promise<CommissionApiResult<CommissionCheckout>> {
  if (!isCommissionId(id)) {
    return { ok: false, failure: { status: 404, code: "COMMISSION_NOT_FOUND" } };
  }

  const result = await request(
    CheckoutResponseSchema,
    `/store/custom/commissions/${id}/checkout/${purpose}`,
    token,
    { method: "POST" },
  );
  if (!result.ok) return result;

  return { ok: true, data: result.data.checkout };
}

/* -------------------------------------------------------------------------- *
 * Withdraw analytics consent (D-42)
 * -------------------------------------------------------------------------- */

/**
 * The customer turned analytics off: detach the anonymous funnel id from their
 * commissions so no further server-side event can be attributed to them.
 *
 * Deliberately separate from `withdrawMarketingConsent`, which is about one
 * photograph. This one changes no commission state and returns a count only.
 */
export async function clearAnalyticsConsent(
  token: string,
): Promise<CommissionApiResult<{ cleared: number }>> {
  return request(
    AnalyticsWithdrawResponseSchema,
    "/store/custom/commissions/analytics/withdraw",
    token,
    { method: "POST" },
  );
}

/* -------------------------------------------------------------------------- *
 * The public gallery (D-39.11, D-39.12)
 * -------------------------------------------------------------------------- */

/** One published work, as the public page is allowed to know it. */
export type GalleryWork = {
  /** Opaque uuid; the only identifier the browser ever receives. */
  publicAssetId: string;
  /** The owner's own chosen name, or `null` for anonymous. */
  displayName: string | null;
  publishedAt: string;
  role: string;
  contentType: string;
};

/**
 * The published works, anonymously.
 *
 * No bearer token: this is the public read, and the browser-facing contract
 * carries only the opaque id. An item whose id could not be a path segment is
 * dropped rather than rendered into a `src` that can never resolve; the rest of
 * the list survives, because one malformed row must not hide the gallery.
 */
export async function listGalleryItems(): Promise<CommissionApiResult<GalleryWork[]>> {
  const result = await requestPublic(GalleryListResponseSchema, "/store/custom/gallery", undefined);
  if (!result.ok) return result;

  const rows = result.data.items ?? result.data.gallery;
  if (!rows) {
    return { ok: false, failure: { status: 502, code: "UNEXPECTED_RESPONSE" } };
  }

  const works: GalleryWork[] = [];
  for (const row of rows) {
    if (!isPublicAssetId(row.public_asset_id)) {
      console.warn("[commissions] gallery returned an item whose id is not a public asset id.");
      continue;
    }
    works.push({
      publicAssetId: row.public_asset_id,
      displayName: row.display_name?.trim() || null,
      publishedAt: row.published_at,
      role: row.role,
      contentType: row.content_type,
    });
  }

  return { ok: true, data: works };
}

/** The signed thumbnail, as minted by Medusa for the redirect route. */
export type GalleryThumbnail = {
  url: string;
  expiresAt: string;
  contentType: string;
};

/**
 * The 300 s signed GET of one published derivative (D-39.12).
 *
 * The URL is minted per request and handed straight to a `302`, so it is never
 * cached, never logged and never placed in a page: the browser sees the storage
 * host for exactly one image load.
 *
 * A URL that is not http(s) is refused here rather than redirected to: a
 * malformed upstream answer must not become a `Location` header.
 */
export async function fetchGalleryThumbnailUrl(
  publicAssetId: string,
): Promise<CommissionApiResult<GalleryThumbnail>> {
  if (!isPublicAssetId(publicAssetId)) {
    return { ok: false, failure: { status: 404, code: "ASSET_NOT_FOUND" } };
  }

  const result = await requestPublic(
    GalleryThumbnailResponseSchema,
    `/store/custom/gallery/${encodeURIComponent(publicAssetId)}/thumbnail`,
    "no-store",
  );
  if (!result.ok) return result;

  let protocol: string;
  try {
    protocol = new URL(result.data.url).protocol;
  } catch {
    protocol = "";
  }
  if (protocol !== "https:" && protocol !== "http:") {
    console.warn("[commissions] gallery thumbnail answered a non-http url.");
    return { ok: false, failure: { status: 502, code: "UNEXPECTED_RESPONSE" } };
  }

  return {
    ok: true,
    data: {
      url: result.data.url,
      expiresAt: result.data.expires_at,
      contentType: result.data.content_type,
    },
  };
}

/* -------------------------------------------------------------------------- *
 * Withdraw marketing consent (D-39.8, customer half)
 * -------------------------------------------------------------------------- */

/**
 * The customer's withdrawal of the promotional permission on one asset.
 *
 * This is not the delete-on-request control: the photograph stays in the
 * commission, only its public copy goes. Medusa decides ownership, purges the
 * published object before clearing the consent columns (D-39.9) and answers a
 * repeat as success, so there is nothing to check here beyond a 2xx.
 */
export async function withdrawMarketingConsent(
  token: string,
  id: string,
  assetId: string,
): Promise<CommissionApiResult<{ alreadyWithdrawn: boolean }>> {
  if (!isCommissionId(id) || !isCommissionId(assetId)) {
    return { ok: false, failure: { status: 404, code: "ASSET_NOT_FOUND" } };
  }

  const result = await request(
    WithdrawMarketingConsentResponseSchema,
    `/store/custom/commissions/${id}/assets/${assetId}/marketing-consent`,
    token,
    { method: "DELETE" },
  );
  if (!result.ok) return result;

  return { ok: true, data: { alreadyWithdrawn: result.data.already_private ?? false } };
}
