import "server-only";
import { getNewsletterConfig } from "@/lib/env";
import { resendOutcome, type SubscribeOutcome } from "@/lib/newsletter/policy";

/**
 * Adds one address to the Resend audience that backs the 3D Print Studio letter.
 *
 * The storefront never imports the Resend SDK: a single POST keeps the bundle
 * small and the only value that leaves this process is the address itself.
 * Provider errors are logged by status code only — never the address, the
 * audience id, or the response body, all of which can carry personal data.
 */

const RESEND_CONTACTS_URL = "https://api.resend.com/audiences";
const REQUEST_TIMEOUT_MS = 8000;

export type { SubscribeOutcome };

export async function subscribeToNewsletter(email: string): Promise<SubscribeOutcome> {
  const config = getNewsletterConfig();
  if (!config) return "unavailable";

  let response: Response;
  try {
    response = await fetch(`${RESEND_CONTACTS_URL}/${config.audienceId}/contacts`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email, unsubscribed: false }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (cause) {
    console.error(
      "[newsletter] Resend request failed.",
      cause instanceof Error ? cause.name : "unknown",
    );
    return "failed";
  }

  if (response.ok) return resendOutcome(response.status);

  if (response.status >= 500 || response.status === 429) {
    console.error("[newsletter] Resend is unavailable.", response.status);
    return "failed";
  }

  // 409 lands here too: the duplicate rule lives in `resendOutcome`, so this
  // branch is only reached for 4xx that are not success and not duplicates.
  const outcome = resendOutcome(response.status);
  if (outcome === "subscribed") return outcome;

  console.error("[newsletter] Resend rejected the contact.", response.status);
  return outcome;
}
