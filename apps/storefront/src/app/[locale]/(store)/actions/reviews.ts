"use server";

import { revalidatePath } from "next/cache";
import { hasLocale } from "next-intl";
import { routing } from "@/i18n/routing";
import { getCustomerSession } from "@/lib/auth/session";
import { submitReview, type ReviewApiFailure } from "@/lib/reviews/api";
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
  | { status: "submitted"; reviewId: string | null };

const ID_PATTERN = /^[A-Za-z0-9_]{1,128}$/;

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
  const title = readField(formData, "title");
  const body = readField(formData, "body");
  const rating = Number(readField(formData, "rating"));

  if (!ID_PATTERN.test(orderId) || !ID_PATTERN.test(lineItemId)) {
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

  const result = await submitReview(session, {
    order_id: orderId,
    line_item_id: lineItemId,
    rating,
    ...(title.length > 0 ? { title } : {}),
    body,
  });

  if (!result.ok) {
    return { status: "error", key: reviewErrorKey(result.failure) };
  }

  // The account page shows the thank-you state; `/reviews` only changes once a
  // staff decision publishes the row, so it is revalidated for freshness rather
  // than to promise the review is visible.
  revalidatePath(`/${locale}/account/orders/${orderId}`);
  revalidatePath(`/${locale}/reviews`);

  return { status: "submitted", reviewId: result.data.id };
}
