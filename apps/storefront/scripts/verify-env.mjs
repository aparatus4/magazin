#!/usr/bin/env node
/**
 * Deployment gate: validates the storefront's environment before a release.
 *
 * Fails on missing or placeholder Medusa credentials, non-HTTPS or loopback
 * origins, a stale indicative EUR rate, malformed chat destinations, and any
 * NEXT_PUBLIC_* variable that looks like a secret. Development defaults are not
 * applied here: this is the strict production check.
 *
 * Usage:
 *   pnpm --filter @forma/storefront verify:env
 *   VERIFY_ENV_MODE=development pnpm --filter @forma/storefront verify:env
 *
 * Exits 0 when the configuration is deployable, 1 when it is not. Messages name
 * variables and reasons only; values are never printed.
 */
const mode =
  process.env.VERIFY_ENV_MODE === "development" ? "development" : "production";

let schema;
try {
  schema = await import("../src/lib/env/schema.ts");
} catch (error) {
  console.error(`verify-env: could not load the env schema: ${error.message}`);
  process.exit(2);
}

const { parseDeploymentEnv, EnvironmentError } = schema;

try {
  const env = parseDeploymentEnv(process.env, {
    mode,
    requireMedusa: true,
    // The deployment gate is allowed to read the clock; render paths are not.
    now: new Date(),
  });

  console.log(`FORMA storefront environment — ${mode}`);
  console.log(`  Medusa backend : ${env.medusa.backendUrl}`);
  console.log(`  Site origin    : ${env.site.siteUrl}`);
  console.log(`  Asset origin   : ${env.site.assetBaseUrl}`);
  console.log(
    `  EUR display    : ${
      env.currency.rate === null
        ? "disabled (no valid rate)"
        : `${env.currency.rate} RON/EUR as of ${env.currency.rateDate}`
    }`,
  );
  console.log(
    `  Chat CTAs      : ${[
      env.chat.whatsappPhone ? "whatsapp" : null,
      env.chat.messengerPage ? "messenger" : null,
    ]
      .filter(Boolean)
      .join(", ") || "hidden (no valid destination)"}`,
  );
  console.log(`  Search         : ${env.search.meilisearchHost ?? "not configured"}`);
  console.log(`  Stripe key     : ${env.publicStripeKey ? "configured" : "not configured"}`);
  console.log("\nPASS: environment is deployable.");
} catch (error) {
  if (error instanceof EnvironmentError) {
    console.error(`verify-env: ${error.message}`);
    process.exit(1);
  }
  console.error(`verify-env: ${error.message}`);
  process.exit(2);
}
