import "server-only";
import Medusa from "@medusajs/js-sdk";
import { getMedusaEnv } from "../env";

let client: Medusa | null = null;

/**
 * Lazily create the Store API client so a build without Medusa credentials can
 * still compile and prerender the static shell. Catalogue reads fail closed at
 * request time and are rendered behind Suspense boundaries.
 */
export function getMedusaClient(): Medusa {
  if (!client) {
    const { baseUrl, publishableKey } = getMedusaEnv();
    client = new Medusa({
      baseUrl,
      publishableKey,
      debug: false,
    });
  }

  return client;
}
