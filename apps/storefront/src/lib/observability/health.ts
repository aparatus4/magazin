/**
 * The liveness payload for `GET /api/health` (§9.9).
 *
 * Liveness only: it answers "this process is serving requests", not "every
 * dependency is healthy". A probe that checks the database turns a slow query
 * into a paged incident for a storefront that is still rendering pages, and it
 * would make the external monitor duplicate what `forma doctor` already checks
 * on the box (containers, disk, backups, TLS, ClamAV signatures).
 *
 * The timestamp is what makes a cached or proxied 200 detectable: the response
 * is `no-store`, and a monitor that receives an old `time` twice knows it is
 * reading a cache rather than the app.
 */
export interface HealthPayload {
  status: "ok";
  service: "storefront";
  /** ISO-8601, generated per request. */
  time: string;
}

export function healthPayload(now: Date): HealthPayload {
  return { status: "ok", service: "storefront", time: now.toISOString() };
}
