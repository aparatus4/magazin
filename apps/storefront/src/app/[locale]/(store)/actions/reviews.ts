"use server";

import { revalidatePath } from "next/cache";
import { hasLocale } from "next-intl";
import { REVIEW_PHOTO_LIMITS } from "@forma/contracts/review";
import { routing } from "@/i18n/routing";
import { getCustomerSession } from "@/lib/auth/session";
import {
  submitReview,
  uploadReviewPhoto,
  type ReviewApiFailure,
} from "@/lib/reviews/api";
import { mutationErrorKey } from "@/lib/security/policy";
import { guardMutation } from "@/lib/security/request";

/**
 * The customer's one review mutation (§9.8 item 6).
 *
 * A Server Action is a public POST endpoint, so it takes the customer from the
 * session (never from the form), validates every field itself, and answers with
 * an i18n key rather than provider detail. The order and line item are the
 * customer's own claim; the server checks them against the Order module, which is
 * why a forged pair is refused rather than accepted into a pending row.
 */

export type ReviewActionState =
  | { status: "idle" }
  | { status: "error"; key: string }
  | {
      status: "submitted";
      reviewId: string | null;
      /** Null when the customer attached no photo at all. */
      photos: { uploaded: number; failed: number } | null;
    };

const ID_PATTERN = /^[A-Za-z0-9_]{1,128}$/;

/**
 * Which bought object the review is about, as the form names it.
 *
 * Narrower than `SubmitReviewInput` on purpose: this is only the subject half, so
 * the rating, title and body are attached in one place below.
 */
type ReviewSubject =
  | { order_id: string; line_item_id: string }
  | { commission_id: string };

/**
 * The photo files the form carried, already bounded by the contract.
 *
 * A Server Action POST is a public endpoint, so this list is validated here: the
 * count, the declared type and the byte size are all re-checked, and Medusa
 * re-checks the bytes and re-encodes them. `rights` is not read from the form —
 * the action sends `rights: true` only after the customer ticked the box, and the
 * form will not submit with photos and no tick.
 */
function readPhotos(formData: FormData): { files: File[]; error: string | null } {
  const files = formData
    .getAll("photos")
    .filter((entry): entry is File => entry instanceof File && entry.size > 0);

  if (files.length === 0) return { files: [], error: null };
  if (files.length > REVIEW_PHOTO_LIMITS.count) {
    return { files: [], error: "formPhotoLimit" };
  }
  for (const file of files) {
    if (!(REVIEW_PHOTO_LIMITS.types as readonly string[]).includes(file.type)) {
      return { files: [], error: "formPhotoType" };
    }
    if (file.size > REVIEW_PHOTO_LIMITS.bytes) {
      return { files: [], error: "formPhotoTooLarge" };
    }
  }
  return { files, error: null };
}

const resolveLocale = (value: FormDataEntryValue | null) =>
  typeof value === "string" && hasLocale(routing.locales, value) ? value : null;

const readField = (formData: FormData, name: string): string => {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim() : "";
};

function reviewErrorKey(failure: ReviewApiFailure): string {
  switch (failure.code) {
    case "ALREADY_REVIEWED":
      return "errorAlready";
    case "ORDER_NOT_ELIGIBLE":
    case "LINE_ITEM_NOT_REVIEWABLE":
    case "COMMISSION_NOT_ELIGIBLE":
      return "errorNotEligible";
    case "RATE_LIMITED":
      return "errorRate";
    case "AUTHENTICATION_REQUIRED":
      return "errorSession";
    default:
      return "errorGeneric";
  }
}

export async function submitReviewAction(
  _previousState: ReviewActionState,
  formData: FormData,
): Promise<ReviewActionState> {
  const locale = resolveLocale(formData.get("locale")) ?? routing.defaultLocale;

  try {
    await guardMutation("review:submit");
  } catch (error) {
    return { status: "error", key: mutationErrorKey(error) ?? "errorGeneric" };
  }

  const session = await getCustomerSession();
  if (!session) return { status: "error", key: "errorSession" };

  const orderId = readField(formData, "order_id");
  const lineItemId = readField(formData, "line_item_id");
  const commissionId = readField(formData, "commission_id");
  const title = readField(formData, "title");
  const body = readField(formData, "body");
  const rating = Number(readField(formData, "rating"));
  const photos = readPhotos(formData);

  /**
   * One subject, and the form says which: a commission review names the
   * commission, a catalogue review names the order line. Both are the customer's
   * own claim — the API checks them against the Commission or Order module — but
   * a malformed id is refused here rather than sent.
   */
  const subject: ReviewSubject | null =
    commissionId.length > 0
      ? ID_PATTERN.test(commissionId)
        ? { commission_id: commissionId }
        : null
      : ID_PATTERN.test(orderId) && ID_PATTERN.test(lineItemId)
        ? { order_id: orderId, line_item_id: lineItemId }
        : null;

  if (!subject) {
    return { status: "error", key: "errorGeneric" };
  }
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return { status: "error", key: "errorRating" };
  }
  if (body.length < 10 || body.length > 2000) {
    return { status: "error", key: "errorBody" };
  }
  if (title.length > 120) {
    return { status: "error", key: "errorTitle" };
  }
  if (photos.error) {
    return { status: "error", key: photos.error };
  }

  const result = await submitReview(session, {
    ...subject,
    rating,
    ...(title.length > 0 ? { title } : {}),
    body,
  });

  if (!result.ok) {
    return { status: "error", key: reviewErrorKey(result.failure) };
  }

  /**
   * Photos are uploaded here, inside the action, rather than from the browser
   * after it returns.
   *
   * A Server Action's response re-renders the page it was called from, so the
   * order page flips to its "already reviewed" state the moment this action
   * resolves — a client-side upload scheduled after that never runs, which the
   * browser proof caught as a review with no photo. Uploading before returning
   * makes the review and its images one outcome. A failed photo does not fail
   * the review: the words are already written and are worth keeping, and the
   * count is reported so the page can say what happened.
   */
  let photoReport: { uploaded: number; failed: number } | null = null;

  if (photos.files.length > 0) {
    let uploaded = 0;
    let failed = 0;

    for (const [position, file] of photos.files.entries()) {
      const data = Buffer.from(await file.arrayBuffer()).toString("base64");
      const upload = await uploadReviewPhoto(session, result.data.id, {
        position,
        data,
        content_type: file.type,
      });
      if (upload.ok) uploaded += 1;
      else failed += 1;
    }

    photoReport = { uploaded, failed };
  }

  // The account page shows the thank-you state; `/reviews` only changes once a
  // staff decision publishes the row, so it is revalidated for freshness rather
  // than to promise the review is visible.
  if ("commission_id" in subject) {
    revalidatePath(`/${locale}/account/commissions/${subject.commission_id}`);
  } else {
    revalidatePath(`/${locale}/account/orders/${subject.order_id}`);
  }
  revalidatePath(`/${locale}/reviews`);

  return { status: "submitted", reviewId: result.data.id, photos: photoReport };
}
