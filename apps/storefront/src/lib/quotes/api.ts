import "server-only";
import {
  QuoteAssetDtoSchema,
  QuoteCapabilitiesSchema,
  QuoteDtoSchema,
  QuoteSummaryDtoSchema,
  UploadIntentSchema,
  type CreateQuoteInput,
  type CreateUploadIntentInput,
  type FinalizeQuoteUpload,
  type QuoteAssetDto,
  type QuoteCapabilities,
  type QuoteDto,
  type QuoteSummaryDto,
} from "@forma/contracts/quote";
import { z } from "zod";
import { getMedusaEnv } from "../env";
import { isQuoteId } from "./policy";

/**
 * The one place the storefront speaks to the quote Store API.
 *
 * The customer JWT lives in an HttpOnly cookie, so no browser calls these routes
 * directly: every read and every mutation goes through the server, which
 * attaches the bearer token here. This module is `server-only` for the same
 * reason the commission client is — importing it from a Client Component is a
 * build error rather than a runtime leak of the request shape.
 *
 * Responses are parsed with the shared contract schemas: Medusa answering an
 * unexpected shape is a failure here, not a half-rendered page.
 */

/** A Medusa call that will not hang a render: the quote pages are request-scoped. */
const QUOTE_API_TIMEOUT_MS = 8_000;

/**
 * The payment pair gets its own, longer budget.
 *
 * `…/checkout` is not one request: it builds the cart, adds the priced line,
 * prices shipping, opens a Payment Collection and creates the Stripe session,
 * each its own workflow round trip to a remote Postgres. Measured cold against
 * Neon it exceeded 8 s, and the page read that as an unreachable backend.
 * `…/complete` runs `completeCartWorkflow`, which is heavier still.
 */
const QUOTE_PAYMENT_TIMEOUT_MS = 25_000;

export type QuoteApiFailure = {
  /** HTTP status, or 0 for a network/timeout/unconfigured failure. */
  status: number;
  /** Stable code from `{ type, code, message }`, when Medusa sent one. */
  code: string | null;
};

export type QuoteApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; failure: QuoteApiFailure };

const ErrorBodySchema = z.object({
  type: z.string().optional(),
  code: z.string().optional(),
  message: z.string().optional(),
});

const ListResponseSchema = z.object({
  quotes: z.array(QuoteSummaryDtoSchema),
  count: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
});

const DetailResponseSchema = z.object({ quote: QuoteDtoSchema });

const CheckoutResponseSchema = z.object({
  checkout: z.object({
    cart_id: z.string(),
    payment_collection_id: z.string(),
    payment_session_id: z.string(),
    client_secret: z.string().min(1).nullable(),
    amount: z.number().finite().nonnegative(),
    currency_code: z.string().regex(/^[a-z]{3}$/),
    created: z.boolean(),
  }),
  quote: QuoteSummaryDtoSchema,
});

const CompleteResponseSchema = z.object({
  order: z.object({
    id: z.string(),
    display_id: z.number().int().nullable(),
    total: z.number().finite().nonnegative(),
    currency_code: z.string().regex(/^[a-z]{3}$/),
    created_at: z.string(),
  }),
  created: z.boolean(),
});

export type QuoteCheckout = z.infer<typeof CheckoutResponseSchema>["checkout"];
export type QuoteCompletion = z.infer<typeof CompleteResponseSchema>;

async function failureFrom(response: Response): Promise<QuoteApiFailure> {
  // Never log or surface the body: it can carry an upstream detail.
  try {
    const parsed = ErrorBodySchema.safeParse(await response.json());
    const code = parsed.success ? (parsed.data.code ?? null) : null;
    return { status: response.status, code };
  } catch {
    return { status: response.status, code: null };
  }
}

/** A success body, read without trusting it (an empty body reads as `{}`). */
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
  init: { method: "GET" | "POST"; body?: unknown; timeoutMs?: number } = { method: "GET" },
): Promise<QuoteApiResult<T>> {
  let baseUrl: string;
  let publishableKey: string;
  try {
    ({ baseUrl, publishableKey } = getMedusaEnv());
  } catch {
    console.warn(`[quotes] ${init.method} ${path} skipped: Medusa is not configured.`);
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
      // Customer reads are the `no-store` half of D-17.
      cache: "no-store",
      signal: AbortSignal.timeout(init.timeoutMs ?? QUOTE_API_TIMEOUT_MS),
    });
  } catch (error) {
    console.warn(
      `[quotes] ${init.method} ${path} failed: ${error instanceof Error ? error.name : "unknown"}`,
    );
    return { ok: false, failure: { status: 0, code: null } };
  }

  if (!response.ok) {
    return { ok: false, failure: await failureFrom(response) };
  }

  const parsed = schema.safeParse(await readJsonBody(response));
  if (!parsed.success) {
    console.warn(`[quotes] ${init.method} ${path} answered an unexpected shape.`);
    return { ok: false, failure: { status: response.status, code: "UNEXPECTED_RESPONSE" } };
  }

  return { ok: true, data: parsed.data };
}

/** The owner's own quotes, one page. The owner is the token, never a query. */
export async function listQuotes(
  token: string,
  input: { limit?: number; offset?: number } = {},
): Promise<QuoteApiResult<{ quotes: QuoteSummaryDto[]; count: number }>> {
  const query = new URLSearchParams();
  if (input.limit) query.set("limit", String(input.limit));
  if (input.offset) query.set("offset", String(input.offset));
  const suffix = query.size > 0 ? `?${query.toString()}` : "";

  const result = await request(ListResponseSchema, `/store/custom/quotes${suffix}`, token);
  if (!result.ok) return result;

  return {
    ok: true,
    data: { quotes: result.data.quotes, count: result.data.count },
  };
}

export async function getQuote(
  token: string,
  id: string,
): Promise<QuoteApiResult<{ quote: QuoteDto }>> {
  if (!isQuoteId(id)) {
    return { ok: false, failure: { status: 404, code: "QUOTE_NOT_FOUND" } };
  }
  return request(DetailResponseSchema, `/store/custom/quotes/${id}`, token);
}

/**
 * The one acceptance.
 *
 * The body is the exact revision and digest the customer was shown — never
 * "yes" — so a price that moved underneath the page is answered with
 * `PRICE_DRIFT` rather than a charge at a stale number.
 */
export async function acceptQuote(
  token: string,
  id: string,
  input: {
    expected_aggregate_version: number;
    accepted_spec_revision: number;
    snapshot_sha256: string;
  },
): Promise<QuoteApiResult<{ quote: QuoteDto }>> {
  if (!isQuoteId(id)) {
    return { ok: false, failure: { status: 404, code: "QUOTE_NOT_FOUND" } };
  }
  return request(DetailResponseSchema, `/store/custom/quotes/${id}/accept`, token, {
    method: "POST",
    body: input,
  });
}

/**
 * Prepares the full-payment checkout: the server-priced cart, the shipping
 * method, the Payment Collection and the Stripe session's client secret.
 *
 * The address and email are the customer's own data. The amount and the
 * currency are the cart's and are never sent.
 */
export async function startQuotePayment(
  token: string,
  id: string,
  input: {
    email: string;
    shipping_address: {
      first_name: string;
      last_name: string;
      address_1: string;
      address_2?: string | null;
      city: string;
      postal_code: string;
      province?: string | null;
      country_code: "ro";
      phone?: string | null;
    };
  },
): Promise<QuoteApiResult<{ checkout: QuoteCheckout; quote: QuoteSummaryDto }>> {
  if (!isQuoteId(id)) {
    return { ok: false, failure: { status: 404, code: "QUOTE_NOT_FOUND" } };
  }
  return request(CheckoutResponseSchema, `/store/custom/quotes/${id}/checkout`, token, {
    method: "POST",
    body: input,
    timeoutMs: QUOTE_PAYMENT_TIMEOUT_MS,
  });
}

/** Runs Medusa's own cart completion; idempotent per cart id. */
export async function completeQuotePayment(
  token: string,
  id: string,
): Promise<QuoteApiResult<QuoteCompletion>> {
  if (!isQuoteId(id)) {
    return { ok: false, failure: { status: 404, code: "QUOTE_NOT_FOUND" } };
  }
  return request(CompleteResponseSchema, `/store/custom/quotes/${id}/complete`, token, {
    method: "POST",
    body: {},
    timeoutMs: QUOTE_PAYMENT_TIMEOUT_MS,
  });
}

/* ------------------------------------------------------------------------- *
 * Starting a quote (§9.7's quote-surface box, the create/upload half)
 *
 * Three calls, in order: create the quote (options + quantity + notes), ask for
 * one signed upload intent, then finalize with the measured bytes. Medusa owns
 * every key, the ceiling and the state; nothing here can widen the intake.
 * ------------------------------------------------------------------------- */

const CapabilitiesResponseSchema = z.object({
  capabilities: QuoteCapabilitiesSchema,
});

const UploadIntentResponseSchema = z.object({
  asset: QuoteAssetDtoSchema,
  upload_intent: UploadIntentSchema,
});

const FinalizeResponseSchema = z.object({
  asset: QuoteAssetDtoSchema,
  quote: QuoteSummaryDtoSchema,
  already_finalized: z.boolean(),
  job_id: z.string().nullable(),
  queued: z.boolean(),
});

export type QuoteUploadIntent = z.infer<typeof UploadIntentResponseSchema>["upload_intent"];
export type QuoteFinalizeResult = z.infer<typeof FinalizeResponseSchema>;

/** The menu the start form may offer. Server-owned configuration, never invented. */
export async function getQuoteCapabilities(
  token: string,
): Promise<QuoteApiResult<QuoteCapabilities>> {
  const result = await request(
    CapabilitiesResponseSchema,
    "/store/custom/quotes/capabilities",
    token,
  );
  if (!result.ok) return result;
  return { ok: true, data: result.data.capabilities };
}

export async function createQuote(
  token: string,
  input: CreateQuoteInput,
): Promise<QuoteApiResult<{ quote: QuoteDto }>> {
  return request(DetailResponseSchema, "/store/custom/quotes", token, {
    method: "POST",
    body: input,
  });
}

export async function createQuoteUploadIntent(
  token: string,
  id: string,
  input: CreateUploadIntentInput,
): Promise<QuoteApiResult<{ asset: QuoteAssetDto; upload_intent: QuoteUploadIntent }>> {
  if (!isQuoteId(id)) {
    return { ok: false, failure: { status: 404, code: "QUOTE_NOT_FOUND" } };
  }
  return request(
    UploadIntentResponseSchema,
    `/store/custom/quotes/${id}/assets/upload-intents`,
    token,
    { method: "POST", body: input },
  );
}

/**
 * Hands Medusa the browser's *claim* about the object it just PUT (bytes and
 * SHA-256). The server measures the stored object itself; a disagreement is a
 * refusal, not a correction.
 */
export async function finalizeQuoteUpload(
  token: string,
  id: string,
  assetId: string,
  input: FinalizeQuoteUpload,
): Promise<QuoteApiResult<QuoteFinalizeResult>> {
  if (!isQuoteId(id)) {
    return { ok: false, failure: { status: 404, code: "QUOTE_NOT_FOUND" } };
  }
  return request(
    FinalizeResponseSchema,
    `/store/custom/quotes/${id}/assets/${assetId}/finalize`,
    token,
    { method: "POST", body: input },
  );
}
