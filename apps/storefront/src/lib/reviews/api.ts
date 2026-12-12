import "server-only";

import { z } from "zod";
import type { CustomerSession } from "../auth/session";
import { customerAuthHeaders } from "../auth/session";
import { getMedusaEnv } from "../env";

/**
 * The storefront's one door to the review Store API (§9.8 item 6).
 *
 * The customer JWT is an HttpOnly cookie, so a browser cannot call these routes
 * directly; every read and the one mutation go through the server, which
 * attaches the bearer token here. `server-only` makes a Client Component import a
 * build error rather than a runtime leak of the request shape.
 *
 * Responses are parsed with strict zod objects: Medusa answering with a shape we
 * did not design is a failure here, not a half-rendered form.
 */

const TIMEOUT_MS = 8_000;

export type ReviewApiFailure = {
  /** HTTP status, or 0 for a network/timeout failure. */
  status: number;
  /** Stable code from `{ type, code, message }`, when Medusa sent one. */
  code: string | null;
};

export type ReviewApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; failure: ReviewApiFailure };

const ErrorBodySchema = z
  .object({ type: z.string().optional(), code: z.string().optional(), message: z.string().optional() })
  .passthrough();

export const EligibleReviewItemSchema = z.object({
  order_id: z.string().min(1),
  order_display_id: z.number().int().nullable().optional(),
  order_created_at: z.string().nullable().optional(),
  line_item_id: z.string().min(1),
  product_id: z.string().min(1),
  product_handle: z.string().nullable().optional(),
  product_title: z.string().optional(),
  variant_title: z.string().nullable().optional(),
  quantity: z.number().int().optional(),
  reviewed: z.boolean(),
});

export type EligibleReviewItem = z.infer<typeof EligibleReviewItemSchema>;

const EligibleResponseSchema = z.object({ items: z.array(EligibleReviewItemSchema) });

const CreatedSchema = z.object({
  review: z.object({
    id: z.string(),
    status: z.string(),
    rating: z.number(),
  }),
});

async function request(
  session: CustomerSession,
  path: string,
  init: { method: "GET" | "POST" | "DELETE"; body?: unknown } = { method: "GET" },
): Promise<{ response: Response; body: unknown }> {
  // The publishable key is not optional on a custom `/store` route: Medusa's
  // middleware runs before `authenticate` and answers 400 `not_allowed` without
  // it, which looks like a broken read rather than a missing header.
  const { baseUrl, publishableKey } = getMedusaEnv();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const response = await fetch(`${baseUrl.replace(/\/$/, "")}${path}`, {
      method: init.method,
      headers: {
        accept: "application/json",
        "x-publishable-api-key": publishableKey,
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
        ...customerAuthHeaders(session.token),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: controller.signal,
      cache: "no-store",
    });

    const text = await response.text();
    let parsed: unknown = {};
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = {};
      }
    }
    return { response, body: parsed };
  } finally {
    clearTimeout(timer);
  }
}

function failureFrom(status: number, body: unknown): ReviewApiFailure {
  const parsed = ErrorBodySchema.safeParse(body);
  const code = parsed.success ? (parsed.data.code ?? null) : null;
  return { status, code };
}

/** Line items this customer may still review, newest order first. */
export async function listEligibleReviews(
  session: CustomerSession,
): Promise<ReviewApiResult<EligibleReviewItem[]>> {
  try {
    const { response, body } = await request(session, "/store/custom/reviews/eligible");
    if (!response.ok) return { ok: false, failure: failureFrom(response.status, body) };

    const parsed = EligibleResponseSchema.safeParse(body);
    if (!parsed.success) return { ok: false, failure: { status: 0, code: "INVALID_RESPONSE" } };
    return { ok: true, data: parsed.data.items };
  } catch {
    return { ok: false, failure: { status: 0, code: null } };
  }
}

export type SubmitReviewInput = {
  order_id: string;
  line_item_id: string;
  rating: number;
  title?: string;
  body: string;
};

export async function submitReview(
  session: CustomerSession,
  input: SubmitReviewInput,
): Promise<ReviewApiResult<{ id: string; status: string }>> {
  try {
    const { response, body } = await request(session, "/store/custom/reviews", {
      method: "POST",
      body: input,
    });
    if (!response.ok) return { ok: false, failure: failureFrom(response.status, body) };

    const parsed = CreatedSchema.safeParse(body);
    if (!parsed.success) return { ok: false, failure: { status: 0, code: "INVALID_RESPONSE" } };
    return { ok: true, data: { id: parsed.data.review.id, status: parsed.data.review.status } };
  } catch {
    return { ok: false, failure: { status: 0, code: null } };
  }
}

export type UploadReviewPhotoInput = {
  /** 0..2, the slot the customer's picker filled. */
  position: number;
  /** Base64 of the file the browser read; the server re-encodes it. */
  data: string;
  content_type: string;
};

/**
 * Attach one photograph to a pending review.
 *
 * The base64 envelope is what Medusa's JSON parser accepts, and the byte cap is
 * enforced there as well: this client is a convenience, not the control. A
 * refusal comes back as a code the form translates.
 */
export async function uploadReviewPhoto(
  session: CustomerSession,
  reviewId: string,
  input: UploadReviewPhotoInput,
): Promise<ReviewApiResult<{ id: string; url: string; width: number; height: number }>> {
  try {
    const { response, body } = await request(
      session,
      `/store/custom/reviews/${encodeURIComponent(reviewId)}/photos`,
      {
        method: "POST",
        body: { ...input, rights: true },
      },
    );
    if (!response.ok) return { ok: false, failure: failureFrom(response.status, body) };

    const parsed = z
      .object({
        photo: z.object({
          id: z.string(),
          url: z.string().url(),
          width: z.number().int().positive(),
          height: z.number().int().positive(),
        }),
      })
      .safeParse(body);
    if (!parsed.success) return { ok: false, failure: { status: 0, code: "INVALID_RESPONSE" } };
    return { ok: true, data: parsed.data.photo };
  } catch {
    return { ok: false, failure: { status: 0, code: null } };
  }
}

/** Remove one photograph from a pending review. */
export async function deleteReviewPhoto(
  session: CustomerSession,
  reviewId: string,
  photoId: string,
): Promise<ReviewApiResult<{ deleted: true }>> {
  try {
    const { response, body } = await request(
      session,
      `/store/custom/reviews/${encodeURIComponent(reviewId)}/photos/${encodeURIComponent(photoId)}`,
      { method: "DELETE" },
    );
    if (!response.ok) return { ok: false, failure: failureFrom(response.status, body) };
    return { ok: true, data: { deleted: true } };
  } catch {
    return { ok: false, failure: { status: 0, code: null } };
  }
}
