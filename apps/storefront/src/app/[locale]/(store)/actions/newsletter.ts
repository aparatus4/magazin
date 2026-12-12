"use server";

import { headers } from "next/headers";
import {
  NEWSLETTER_HONEYPOT_FIELD,
  consumeNewsletterQuota,
  newsletterClientKey,
  parseNewsletterSubmission,
  type NewsletterQuota,
} from "@/lib/newsletter/policy";
import { subscribeToNewsletter } from "@/lib/newsletter/subscribe.server";
import { MutationRejectedError, clientAddress } from "@/lib/security/policy";
import { assertMutationOrigin } from "@/lib/security/request";

/**
 * Newsletter signup. Like the cart actions this is a public POST endpoint: it
 * requires a verifiable same-origin request, validates its own input, throttles
 * by client address, and answers with a message key instead of provider detail.
 * The honeypot plus the throttle are the spam controls (§8: a newsletter form
 * must not be an open relay).
 */

export type NewsletterActionState =
  | { status: "idle" }
  | { status: "ok" }
  | { status: "error"; key: "invalid" | "rate" | "unavailable" | "generic" };

/**
 * Per-process throttle. Serverless instances each keep their own map, so this
 * is a speed bump, not a quota: the provider's own limits and the honeypot are
 * the durable controls.
 */
const quotas = new Map<string, NewsletterQuota>();
const QUOTA_SWEEP_SIZE = 500;

const sweep = (now: number) => {
  if (quotas.size < QUOTA_SWEEP_SIZE) return;
  for (const [key, quota] of quotas) {
    if (now >= quota.resetAt) quotas.delete(key);
  }
};

export async function subscribeAction(
  _previousState: NewsletterActionState,
  formData: FormData,
): Promise<NewsletterActionState> {
  try {
    await assertMutationOrigin();
  } catch (error) {
    if (!(error instanceof MutationRejectedError)) throw error;
    return { status: "error", key: "generic" };
  }

  const submission = parseNewsletterSubmission({
    email: formData.get("email"),
    honeypot: formData.get(NEWSLETTER_HONEYPOT_FIELD),
  });

  // A filled honeypot gets the success state a real subscriber would see, so a
  // bot cannot tell that it was discarded.
  if (submission.status === "discard") return { status: "ok" };
  if (submission.status === "reject") return { status: "error", key: "invalid" };

  const requestHeaders = await headers();
  const clientKey = newsletterClientKey(
    clientAddress(
      requestHeaders.get("x-forwarded-for"),
      requestHeaders.get("x-real-ip"),
      requestHeaders.get("cf-connecting-ip"),
    ),
  );
  if (clientKey) {
    const now = Date.now();
    sweep(now);
    const decision = consumeNewsletterQuota(quotas.get(clientKey), now);
    quotas.set(clientKey, decision.quota);
    if (!decision.allowed) return { status: "error", key: "rate" };
  }

  const outcome = await subscribeToNewsletter(submission.email);
  if (outcome === "subscribed") return { status: "ok" };
  if (outcome === "unavailable") return { status: "error", key: "unavailable" };
  return { status: "error", key: "generic" };
}
