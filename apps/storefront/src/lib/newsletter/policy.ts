/**
 * Pure newsletter-signup rules.
 *
 * No `server-only`, no `process.env`, no `next/headers`: the policy is shared by
 * the Server Action, the provider module and `node --test`, exactly like
 * `lib/cart/policy.ts` and `lib/auth/policy.ts`. Keeping the decisions here is
 * what lets the security rules be exercised without a provider or a request.
 */

export const NEWSLETTER_EMAIL_MAX_LENGTH = 254;

/** Best-effort in-process throttle: enough to blunt a form-flood script. */
export const NEWSLETTER_RATE_LIMIT_MAX = 3;
export const NEWSLETTER_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;

/**
 * A field no human ever fills in. Bots that complete every input are answered
 * with the same success state as a real subscriber, so they learn nothing.
 */
export const NEWSLETTER_HONEYPOT_FIELD = "company";

const EMAIL_PATTERN = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

export type NewsletterEmailProblem = "empty" | "too_long" | "invalid";

/**
 * Trims and lowercases an address before it is validated or sent. The store is
 * an email list, not a mailbox: case folding keeps one person from appearing
 * twice.
 */
export function normalizeNewsletterEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed.toLowerCase();
}

export function newsletterEmailProblem(value: unknown): NewsletterEmailProblem | null {
  const email = normalizeNewsletterEmail(value);
  if (email === null) return "empty";
  if (email.length > NEWSLETTER_EMAIL_MAX_LENGTH) return "too_long";
  if (CONTROL_CHARACTERS.test(email)) return "invalid";
  if (!EMAIL_PATTERN.test(email)) return "invalid";
  if (email.includes("..")) return "invalid";
  if (email.startsWith(".") || email.includes(".@") || email.includes("@.")) return "invalid";
  return null;
}

export type NewsletterSubmission =
  | { status: "accept"; email: string }
  /** A filled honeypot: report success, do nothing. */
  | { status: "discard" }
  | { status: "reject"; problem: NewsletterEmailProblem };

export interface NewsletterFields {
  email?: unknown;
  honeypot?: unknown;
}

/**
 * Parses a submitted form. The honeypot is checked before the address so a bot
 * filling both fields is discarded rather than told what was wrong.
 */
export function parseNewsletterSubmission(fields: NewsletterFields): NewsletterSubmission {
  if (typeof fields.honeypot === "string" && fields.honeypot.trim() !== "") {
    return { status: "discard" };
  }

  const problem = newsletterEmailProblem(fields.email);
  if (problem) return { status: "reject", problem };

  const email = normalizeNewsletterEmail(fields.email);
  // `newsletterEmailProblem` already rejects a null address; this keeps the type
  // honest without a non-null assertion.
  if (email === null) return { status: "reject", problem: "empty" };

  return { status: "accept", email };
}

export interface NewsletterQuota {
  count: number;
  resetAt: number;
}

/**
 * Sliding window over a fixed interval. Pure so the throttle can be tested with
 * an injected clock; the caller owns the per-key map.
 */
export function consumeNewsletterQuota(
  quota: NewsletterQuota | undefined,
  now: number,
): { allowed: boolean; quota: NewsletterQuota } {
  if (!quota || now >= quota.resetAt) {
    return { allowed: true, quota: { count: 1, resetAt: now + NEWSLETTER_RATE_LIMIT_WINDOW_MS } };
  }

  if (quota.count >= NEWSLETTER_RATE_LIMIT_MAX) {
    return { allowed: false, quota };
  }

  return { allowed: true, quota: { count: quota.count + 1, resetAt: quota.resetAt } };
}

/**
 * The throttle key: the address the caller already resolved with
 * `clientAddress` (Cloudflare's header first, then the first forwarded hop),
 * bounded to something a header could not smuggle. Empty when unknown.
 *
 * This module stays dependency-free so `node --test` can import it without the
 * Next.js module resolver — the header chain is parsed exactly once, in
 * `lib/security/policy.ts`.
 */
export function newsletterClientKey(address: string | null): string {
  const value = address?.trim();
  return value && value.length <= 64 ? value : "";
}

export type SubscribeOutcome =
  /** The address is on the list (created now or already present). */
  | "subscribed"
  /** No provider credentials: the caller must not claim a subscription. */
  | "unavailable"
  /** The provider refused or could not be reached. */
  | "failed";

/**
 * Maps a Resend contacts response to an outcome.
 *
 * A duplicate address counts as subscribed: the list already holds them, and
 * telling a stranger "this email is already subscribed" leaks list membership.
 */
export function resendOutcome(status: number): SubscribeOutcome {
  if (status >= 200 && status < 300) return "subscribed";
  if (status === 409) return "subscribed";
  return "failed";
}
