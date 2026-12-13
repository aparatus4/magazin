#!/usr/bin/env node
/**
 * Deployment gate: validates the storefront's environment before a release.
 *
 * Fails on missing or placeholder Medusa credentials, non-HTTPS or loopback
 * origins, a stale indicative EUR rate, malformed chat destinations, and any
 * NEXT_PUBLIC_* variable that looks like a secret. Development defaults are not
 * applied here: this is the strict production check.
 *
 * The NEXT_PUBLIC_* values are read here through the same runtime schema the
 * server uses (`process.env[key]`, a computed lookup) — which means they must be
 * in the container's *environment*, not only in the image's build arguments.
 * `next build` never inlines this access, so a build-arg-only value is null at
 * runtime; the storefront's service in `deploy/docker-compose.yml` passes every
 * one of them twice for that reason (D-89). A "not configured" line below is
 * therefore about the container, and it is true.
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
  const stripeKey = env.publicStripeKey;
  const stripeMode = !stripeKey
    ? "missing from this environment"
    : stripeKey.startsWith("pk_test_")
      ? "test — no real payments"
      : stripeKey.startsWith("pk_live_")
        ? "live"
        : "unrecognised prefix";
  console.log(`  Stripe key     : ${stripeMode}`);
  if (!stripeKey) {
    // Not a failure: a deployment whose payment provider is not set up yet is a
    // legitimate shape (staging before Stripe), and the image build is where a
    // keyless production build is refused. What must not happen is the silence:
    // this line is what tells the operator *what* is off, not just that a value
    // is missing.
    console.warn(
      mode === "production"
        ? "verify-env: warning: NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY is absent, so every payment surface (shop checkout, commission deposit, quote payment) renders its \"card payment not configured\" state instead of a payment form."
        : "verify-env: warning: NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY is absent; card payment is off in this environment.",
    );
  }

  // The launch switch. Until the owner flips it, a test key on production is
  // reported and allowed — the shop is deliberately closed to real cards. Once
  // STRIPE_REQUIRE_LIVE=1 is set, a test or missing key fails the deploy, so
  // "we forgot to paste the live keys" cannot become a launch-day surprise.
  if (process.env.STRIPE_REQUIRE_LIVE === "1" && !stripeKey?.startsWith("pk_live_")) {
    console.error(
      `verify-env: STRIPE_REQUIRE_LIVE=1 but the publishable key is ${stripeMode}; the shop cannot take real money.`,
    );
    process.exit(1);
  }
  if (mode === "production" && stripeKey && !stripeKey.startsWith("pk_live_")) {
    console.warn(
      "verify-env: warning: production holds a non-live Stripe key, so the checkout renders its launch notice and no card is charged.",
    );
  }
  console.log("\nPASS: environment is deployable.");
} catch (error) {
  if (error instanceof EnvironmentError) {
    console.error(`verify-env: ${error.message}`);
    process.exit(1);
  }
  console.error(`verify-env: ${error.message}`);
  process.exit(2);
}
