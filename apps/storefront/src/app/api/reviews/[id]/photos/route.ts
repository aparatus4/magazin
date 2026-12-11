import { NextResponse } from "next/server";

import { REVIEW_PHOTO_LIMITS } from "@forma/contracts/review";

import { getCustomerSession } from "@/lib/auth/session";
import { uploadReviewPhoto } from "@/lib/reviews/api";
import { MutationRejectedError } from "@/lib/security/policy";
import { guardMutation } from "@/lib/security/request";

/**
 * POST /api/reviews/:id/photos — the browser's one hop to Medusa.
 *
 * It exists for the same reason every BFF route here does: the customer JWT is
 * HttpOnly, so the browser cannot sign its own request. The route reads one
 * multipart file, enforces the contract's size and type at the edge, and
 * forwards base64 to Medusa, which re-checks everything (magic bytes, the
 * re-encode, the slot cap, ownership and the pending status).
 *
 * One file per request on purpose: a three-photo review is three small requests
 * that each fail on their own, instead of one 15 MB body that either lands or
 * does not.
 */

export const runtime = "nodejs";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  const session = await getCustomerSession();
  if (!session) {
    return NextResponse.json({ code: "AUTHENTICATION_REQUIRED" }, { status: 401 });
  }

  try {
    await guardMutation("review:photo");
  } catch (error) {
    if (error instanceof MutationRejectedError) {
      return NextResponse.json(
        { code: error.code === "rate_limited" ? "RATE_LIMITED" : "REQUEST_REJECTED" },
        { status: error.code === "rate_limited" ? 429 : 403 },
      );
    }
    throw error;
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ code: "INVALID_INPUT" }, { status: 400 });
  }

  const file = form.get("photo");
  if (!(file instanceof File)) {
    return NextResponse.json({ code: "PHOTO_REQUIRED" }, { status: 400 });
  }

  if (file.size > REVIEW_PHOTO_LIMITS.bytes) {
    return NextResponse.json({ code: "REVIEW_PHOTO_TOO_LARGE" }, { status: 413 });
  }

  if (!(REVIEW_PHOTO_LIMITS.types as readonly string[]).includes(file.type)) {
    return NextResponse.json({ code: "REVIEW_PHOTO_TYPE_UNSUPPORTED" }, { status: 415 });
  }

  const position = Number(form.get("position") ?? 0);
  if (!Number.isInteger(position) || position < 0 || position >= REVIEW_PHOTO_LIMITS.count) {
    return NextResponse.json({ code: "REVIEW_PHOTO_POSITION_INVALID" }, { status: 400 });
  }

  const data = Buffer.from(await file.arrayBuffer()).toString("base64");

  const result = await uploadReviewPhoto(session, id, {
    position,
    data,
    content_type: file.type,
  });

  if (!result.ok) {
    const status = result.failure.status >= 400 ? result.failure.status : 502;
    return NextResponse.json(
      { code: result.failure.code ?? "REVIEW_PHOTO_FAILED" },
      { status },
    );
  }

  return NextResponse.json(result.data, { status: 201 });
}
