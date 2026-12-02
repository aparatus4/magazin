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

async function request<T>(
  schema: z.ZodType<T>,
  path: string,
  token: string,
  init: { method: "GET" | "POST" | "DELETE"; body?: unknown } = { method: "GET" },
): Promise<CommissionApiResult<T>> {
  const { baseUrl, publishableKey } = getMedusaEnv();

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

  const parsed = schema.safeParse(await response.json());
  if (!parsed.success) {
    console.warn(`[commissions] ${init.method} ${path} answered an unexpected shape.`);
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
