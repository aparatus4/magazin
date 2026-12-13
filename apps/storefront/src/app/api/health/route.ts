import { connection } from "next/server";

import { healthPayload } from "@/lib/observability/health";

/**
 * The storefront's liveness probe (§9.9).
 *
 * This is the one URL an external uptime monitor needs: 200 with a JSON body and
 * a fresh timestamp, `no-store` so neither Cloudflare nor a proxy can answer it.
 * It deliberately does not talk to Medusa, Redis or Postgres — a dependency
 * check here would page for a database blip while every page is still rendering,
 * and the dependency matrix already belongs to `forma doctor` on the box and to
 * Medusa's own `/health`.
 *
 * `connection()` is what makes the route dynamic under `cacheComponents`: without
 * it a GET handler with no request read can be prerendered at build time, and the
 * timestamp would freeze. (`dynamic = "force-dynamic"` is the pre-Cache
 * Components spelling and is rejected by this config.)
 */
export async function GET(): Promise<Response> {
  await connection();

  return new Response(JSON.stringify(healthPayload(new Date())), {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store, no-cache, must-revalidate, max-age=0",
      "x-health": "ok",
    },
  });
}
