import { NextResponse } from "next/server";

import { getCustomerSession } from "@/lib/auth/session";
import { deleteReviewPhoto } from "@/lib/reviews/api";
import { MutationRejectedError } from "@/lib/security/policy";
import { guardMutation } from "@/lib/security/request";

/** DELETE /api/reviews/:id/photos/:photo_id — remove one pending-review photo. */
export const runtime = "nodejs";

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string; photo_id: string }> },
) {
  const { id, photo_id: photoId } = await params;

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

  const result = await deleteReviewPhoto(session, id, photoId);
  if (!result.ok) {
    const status = result.failure.status >= 400 ? result.failure.status : 502;
    return NextResponse.json(
      { code: result.failure.code ?? "REVIEW_PHOTO_FAILED" },
      { status },
    );
  }

  return NextResponse.json({ deleted: true });
}
