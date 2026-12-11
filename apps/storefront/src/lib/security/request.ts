import "server-only";
import { cookies, headers } from "next/headers";
import { getCustomerSession } from "../auth/session";
import { readCartId } from "../cart/cookie";
import { getSiteUrl } from "../env";
import {
  IDEMPOTENCY_COOKIE_NAME,
  IDEMPOTENCY_KEY_TTL_MS,
  MUTATION_RATE_LIMITS,
  MutationRejectedError,
  checkMutationOrigin,
  clientAddress,
  consumeRateWindow,
  idempotencyCookieOptions,
  isIdempotencyKey,
  parseIdempotencyCookie,
  registerIdempotencyKey,
  serializeIdempotencyRecords,
  type MutationBucket,
  type RateWindow,
} from "./policy";

/**
 * The server-only half of the mutation guard: it reads the request, applies the
 * pure rules from `policy.ts`, and throws `MutationRejectedError` when a Server
 * Action must not run.
 *
 * The rate-limit windows live in this process. That is a deliberate, documented
 * limit: it stops a scripted flood on one instance, it is not a distributed
 * quota, and a multi-instance deployment must move the counters into a shared
 * store before it can claim one.
 */

const windows = new Map<string, RateWindow>();

/** Atomic, per-instance memory of idempotency keys already consumed. */
const claimedKeys = new Map<string, number>();

/** Keeps a runaway key space bounded; expired windows are cheap to drop. */
const MAX_TRACKED_WINDOWS = 5_000;

function pruneWindows(now: number) {
  if (windows.size < MAX_TRACKED_WINDOWS) return;
  for (const [key, window] of windows) {
    if (window.resetAt <= now) windows.delete(key);
  }
}

function pruneClaimedKeys(now: number) {
  if (claimedKeys.size < MAX_TRACKED_WINDOWS) return;
  for (const [key, usedAt] of claimedKeys) {
    if (now - usedAt >= IDEMPOTENCY_KEY_TTL_MS) claimedKeys.delete(key);
  }
}

/**
 * Rejects a mutation that carries no verifiable same-origin signal. Next.js
 * checks `Origin` against `Host` when the header is present; this also refuses
 * a request that omits it, which is what a non-browser client does.
 */
export async function assertMutationOrigin(): Promise<void> {
  const requestHeaders = await headers();

  const verdict = checkMutationOrigin({
    origin: requestHeaders.get("origin"),
    secFetchSite: requestHeaders.get("sec-fetch-site"),
    referer: requestHeaders.get("referer"),
    host: requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host"),
    siteOrigin: getSiteUrl(),
    allowLoopback: process.env.NODE_ENV !== "production",
  });

  if (verdict === "allow") return;

  console.warn(
    verdict === "missing"
      ? "[security] Mutation without a verifiable origin rejected."
      : "[security] Mutation from a foreign origin rejected.",
  );
  throw new MutationRejectedError("origin_rejected");
}

/**
 * Identity for the per-customer budget: the signed-in customer, else the
 * bearer cart this browser owns, else the client address. The address is
 * enforced in addition to whoever is acting, so rotating carts does not reset
 * the budget.
 */
async function mutationIdentity(): Promise<{ identity: string; address: string | null }> {
  let customerId: string | null = null;
  try {
    customerId = (await getCustomerSession())?.customer.id ?? null;
  } catch {
    // A backend hiccup must not turn into an unthrottled endpoint.
    customerId = null;
  }

  const cartId = customerId ? null : await readCartId();

  const requestHeaders = await headers();
  const address = clientAddress(
    requestHeaders.get("x-forwarded-for"),
    requestHeaders.get("x-real-ip"),
    requestHeaders.get("cf-connecting-ip"),
  );

  // A visitor's very first mutation has no cart cookie yet (`guardMutation`
  // runs before `ensureCart` creates one), so the address is the only identity
  // available. Falling back to a shared "unknown" put every first-time visitor
  // in one bucket that any single actor could exhaust.
  const identity = customerId ?? cartId ?? (address ? `ip:${address}` : "unknown");

  return { identity, address };
}

async function enforceRateLimit(bucket: MutationBucket): Promise<void> {
  const rule = MUTATION_RATE_LIMITS[bucket];
  const { identity, address } = await mutationIdentity();
  const now = Date.now();

  // The acting identity and the network address are counted separately: one
  // customer with a fresh cart must not escape their own budget, and one
  // address must not escape by rotating carts.
  const keys = [`${bucket}|${identity}`];
  if (address) keys.push(`${bucket}|ip:${address}`);

  pruneWindows(now);

  for (const key of keys) {
    const result = consumeRateWindow(windows.get(key), now, rule);
    if (!result.allowed) {
      console.warn(`[security] Mutation rate limit reached for ${bucket}.`);
      throw new MutationRejectedError("rate_limited");
    }
    windows.set(key, result.window);
  }
}

/**
 * Origin check plus rate limit. Call this first in every Server Action that
 * mutates state; a rejection is a code the action translates, never a stack.
 */
export async function guardMutation(bucket: MutationBucket): Promise<void> {
  await assertMutationOrigin();
  await enforceRateLimit(bucket);
}

/**
 * Records an idempotency key submitted with a form and reports whether it is a
 * replay.
 *
 * Two layers, because either alone is insufficient. The in-process map is the
 * atomic one: two concurrent submissions from a double click arrive in the same
 * tick and a cookie read-modify-write cannot see the other request, so the set
 * is claimed in memory first (verified: two simultaneous POSTs with one key
 * added two units before this layer existed). The HttpOnly cookie carries the
 * claim across instances and restarts for the double-submit window; a write
 * from a render would be illegal, a write from the action is not.
 */
export async function claimRequestKey(
  value: unknown,
): Promise<"absent" | "fresh" | "replayed"> {
  if (value === null || value === undefined || value === "") return "absent";
  if (!isIdempotencyKey(value)) return "absent";

  const now = Date.now();

  pruneClaimedKeys(now);
  if (claimedKeys.has(value)) return "replayed";
  claimedKeys.set(value, now);

  const store = await cookies();
  const records = parseIdempotencyCookie(store.get(IDEMPOTENCY_COOKIE_NAME)?.value);
  const claim = registerIdempotencyKey(records, value, now);

  if (claim.replayed) return "replayed";

  store.set(
    IDEMPOTENCY_COOKIE_NAME,
    serializeIdempotencyRecords(claim.records),
    idempotencyCookieOptions(process.env.NODE_ENV === "production"),
  );

  return "fresh";
}

/**
 * Gives a key back after the mutation it guarded failed, so the same form can be
 * submitted again. Without this a rejected add (an unpublished variant, a
 * backend hiccup) would consume the key and answer every retry as a replay.
 */
export async function releaseRequestKey(value: unknown): Promise<void> {
  if (!isIdempotencyKey(value)) return;

  claimedKeys.delete(value);

  const store = await cookies();
  const current = store.get(IDEMPOTENCY_COOKIE_NAME)?.value;
  if (!current) return;

  const records = parseIdempotencyCookie(current).filter((record) => record.key !== value);
  store.set(
    IDEMPOTENCY_COOKIE_NAME,
    serializeIdempotencyRecords(records),
    idempotencyCookieOptions(process.env.NODE_ENV === "production"),
  );
}
