import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * HMAC-SHA256 signing for the catalogue revalidation webhook.
 *
 * Pure Node crypto, no Next.js imports, so the verification path can be tested
 * directly. The header carries the hex digest only (`sha256=<hex>`), never the
 * secret itself, and comparison is constant-time.
 */

export const SIGNATURE_HEADER = "x-forma-signature";
export const MIN_SECRET_LENGTH = 32;

export function signBody(rawBody: string, secret: string): string {
  return createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
}

/**
 * Verifies a `sha256=<hex>` header against the raw request body.
 *
 * Returns false for a missing header, a non-hex digest, or a length mismatch
 * instead of throwing, so a malformed request can never be confused with a
 * configuration error.
 */
export function verifySignature(
  rawBody: string,
  header: string | null | undefined,
  secret: string | null | undefined,
): boolean {
  if (!secret || secret.length < MIN_SECRET_LENGTH) return false;
  if (!header) return false;

  const prefix = "sha256=";
  if (!header.startsWith(prefix)) return false;

  const provided = header.slice(prefix.length).trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(provided)) return false;

  const expected = Buffer.from(signBody(rawBody, secret), "hex");
  const actual = Buffer.from(provided, "hex");

  // timingSafeEqual throws on unequal lengths; the hex regex already pins 32 bytes.
  if (expected.length !== actual.length) return false;

  return timingSafeEqual(expected, actual);
}
