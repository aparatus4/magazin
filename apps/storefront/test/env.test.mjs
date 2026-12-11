import assert from "node:assert/strict";
import { test } from "node:test";
import {
  EnvironmentError,
  parseDeploymentEnv,
  parsePublicEnv,
} from "../src/lib/env/schema.ts";

const NOW = new Date("2026-11-30T12:00:00Z");

const validProduction = {
  NODE_ENV: "production",
  MEDUSA_BACKEND_URL: "https://api.forma.example",
  MEDUSA_PUBLISHABLE_KEY: "pk_0123456789abcdef",
  MEDUSA_SALES_CHANNEL_ID: "sc_01FORMASTOREFRONT000000",
  NEXT_PUBLIC_MEDUSA_URL: "https://api.forma.example",
  NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: "pk_0123456789abcdef",
  NEXT_PUBLIC_SITE_URL: "https://forma.example",
  NEXT_PUBLIC_ASSET_BASE_URL: "https://assets.forma.example",
  EUR_TO_RON_DISPLAY_RATE: "4.6",
  EUR_TO_RON_DISPLAY_RATE_DATE: "2026-11-01",
  WHATSAPP_BUSINESS_PHONE: "+40712345678",
  MESSENGER_PAGE_USERNAME: "forma.studio",
  MEILISEARCH_HOST: "https://search.forma.example",
  MEILISEARCH_API_KEY: "ms_0123456789abcdef0123456789abcdef",
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_0123456789",
};

const parse = (env, options = {}) =>
  parseDeploymentEnv(env, { mode: "production", now: NOW, ...options });

/** Drop keys so a case can assert on their absence without unused bindings. */
const omit = (env, ...keys) =>
  Object.fromEntries(Object.entries(env).filter(([key]) => !keys.includes(key)));

const expectIssues = (env, variable, options) => {
  try {
    parse(env, options);
  } catch (error) {
    assert.ok(error instanceof EnvironmentError, "expected EnvironmentError");
    const variables = error.issues.map((issue) => issue.variable);
    assert.ok(
      variables.includes(variable),
      `expected an issue for ${variable}, got ${JSON.stringify(variables)}`,
    );
    return error;
  }
  assert.fail(`expected ${variable} to be rejected`);
};

test("accepts a complete production configuration", () => {
  const env = parse(validProduction);

  assert.deepEqual(env.medusa, {
    backendUrl: "https://api.forma.example",
    publishableKey: "pk_0123456789abcdef",
    salesChannelId: "sc_01FORMASTOREFRONT000000",
  });
  assert.equal(env.site.siteUrl, "https://forma.example");
  assert.equal(env.site.assetBaseUrl, "https://assets.forma.example");
  assert.deepEqual(env.currency, { rate: 4.6, rateDate: "2026-11-01" });
  assert.deepEqual(env.chat, {
    whatsappPhone: "40712345678",
    messengerPage: "forma.studio",
  });
  assert.equal(env.search.meilisearchHost, "https://search.forma.example");
  assert.equal(
    env.search.meilisearchApiKey,
    "ms_0123456789abcdef0123456789abcdef",
  );
  assert.equal(env.publicStripeKey, "pk_test_0123456789");
});

test("development tolerates an empty environment and keeps local fallbacks", () => {
  const env = parse({}, { mode: "development" });

  assert.equal(env.medusa, null);
  assert.equal(env.site.siteUrl, "http://localhost:3000");
  assert.equal(env.site.assetBaseUrl, "http://localhost:3000");
  assert.deepEqual(env.currency, { rate: null, rateDate: null });
  assert.deepEqual(env.chat, { whatsappPhone: null, messengerPage: null });
});

test("development accepts loopback HTTP origins", () => {
  const env = parse(
    {
      MEDUSA_BACKEND_URL: "http://localhost:9000",
      MEDUSA_PUBLISHABLE_KEY: "pk_localdev1234",
      NEXT_PUBLIC_SITE_URL: "http://localhost:3000",
    },
    { mode: "development" },
  );

  assert.equal(env.medusa.backendUrl, "http://localhost:9000");
});

test("production requires a site origin", () => {
  expectIssues(omit(validProduction, "NEXT_PUBLIC_SITE_URL"), "NEXT_PUBLIC_SITE_URL");
});

test("production requires Medusa credentials", () => {
  const env = omit(
    validProduction,
    "MEDUSA_BACKEND_URL",
    "MEDUSA_PUBLISHABLE_KEY",
    "NEXT_PUBLIC_MEDUSA_URL",
    "NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY",
  );

  expectIssues(env, "MEDUSA_BACKEND_URL");
  expectIssues(env, "MEDUSA_PUBLISHABLE_KEY");
});

test("the sales channel id is optional but must be a Medusa id when set", () => {
  const without = omit(validProduction, "MEDUSA_SALES_CHANNEL_ID");
  const parsed = parse(without);

  assert.ok(parsed.medusa);
  assert.equal(parsed.medusa.salesChannelId, null);

  expectIssues(
    { ...validProduction, MEDUSA_SALES_CHANNEL_ID: "storefront" },
    "MEDUSA_SALES_CHANNEL_ID",
  );
  expectIssues(
    { ...validProduction, MEDUSA_SALES_CHANNEL_ID: "sc_short" },
    "MEDUSA_SALES_CHANNEL_ID",
  );
});

test("production rejects a public HTTP backend origin", () => {
  expectIssues(
    { ...validProduction, MEDUSA_BACKEND_URL: "http://api.forma.example", NEXT_PUBLIC_MEDUSA_URL: undefined },
    "MEDUSA_BACKEND_URL",
  );
  // A loopback backend is the private server hop of a single-box deploy, not a
  // browser-facing origin, so it is accepted in production (see the
  // private-network case below); a public-shaped name on plain HTTP is not.
  expectIssues(
    { ...validProduction, MEDUSA_BACKEND_URL: "http://staging.api.forma.example" },
    "MEDUSA_BACKEND_URL",
  );
});

test("origins must not carry a path", () => {
  expectIssues(
    { ...validProduction, NEXT_PUBLIC_SITE_URL: "https://forma.example/ro" },
    "NEXT_PUBLIC_SITE_URL",
  );
});

test("rejects placeholder values", () => {
  expectIssues(
    { ...validProduction, MEDUSA_PUBLISHABLE_KEY: "pk_replace_me", NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: "pk_replace_me" },
    "MEDUSA_PUBLISHABLE_KEY",
  );
  expectIssues(
    { ...validProduction, NEXT_PUBLIC_SITE_URL: "https://example.com" },
    "NEXT_PUBLIC_SITE_URL",
  );
});

test("browser Medusa config must match the server config", () => {
  expectIssues(
    { ...validProduction, NEXT_PUBLIC_MEDUSA_URL: "https://other.forma.example" },
    "NEXT_PUBLIC_MEDUSA_URL",
  );
  expectIssues(
    { ...validProduction, NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: "pk_ffffffffffffffff" },
    "NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY",
  );
});

test("a private-network backend origin is allowed and may differ from the public one", () => {
  // What the compose stack actually runs: the server reaches Medusa over the
  // compose network on plain HTTP, the browser is sent to the public API.
  const env = parse({
    ...validProduction,
    MEDUSA_BACKEND_URL: "http://medusa:9000",
    NEXT_PUBLIC_MEDUSA_URL: "https://api.forma.example",
  });
  assert.equal(env.medusa?.backendUrl, "http://medusa:9000");
  assert.equal(env.medusa?.publishableKey, "pk_0123456789abcdef");

  // The build phase passes the API on loopback for the same reason.
  const built = parse({
    ...validProduction,
    MEDUSA_BACKEND_URL: "http://127.0.0.1:9000",
    NEXT_PUBLIC_MEDUSA_URL: "https://api.forma.example",
  });
  assert.equal(built.medusa?.backendUrl, "http://127.0.0.1:9000");

  // The search box is reached the same way and follows the same rule.
  const searched = parse({
    ...validProduction,
    MEDUSA_BACKEND_URL: "http://medusa:9000",
    MEILISEARCH_HOST: "http://meilisearch:7700",
    MEILISEARCH_API_KEY: "ms_0123456789abcdef0123456789abcdef",
  });
  assert.equal(searched.search.meilisearchHost, "http://meilisearch:7700");
  expectIssues(
    { ...validProduction, MEILISEARCH_HOST: "http://search.forma.example" },
    "MEILISEARCH_HOST",
  );

  // A dotted name is a public-shaped name, so it is still held to https and to
  // the one-backend rule.
  expectIssues(
    {
      ...validProduction,
      MEDUSA_BACKEND_URL: "http://api.internal.example",
      NEXT_PUBLIC_MEDUSA_URL: "https://api.forma.example",
    },
    "MEDUSA_BACKEND_URL",
  );
  expectIssues(
    {
      ...validProduction,
      MEDUSA_BACKEND_URL: "https://api.internal.example",
      NEXT_PUBLIC_MEDUSA_URL: "https://api.forma.example",
    },
    "NEXT_PUBLIC_MEDUSA_URL",
  );
});

test("rejects NEXT_PUBLIC variables that look like secrets", () => {
  const error = expectIssues(
    { ...validProduction, NEXT_PUBLIC_STRIPE_SECRET_KEY: "sk_live_should_never_ship" },
    "NEXT_PUBLIC_STRIPE_SECRET_KEY",
  );
  assert.ok(
    !error.message.includes("sk_live_should_never_ship"),
    "the error message must not echo the value",
  );
});

test("production rejects unknown public variables, development does not", () => {
  expectIssues({ ...validProduction, NEXT_PUBLIC_ANALYTICS_ID: "abc" }, "NEXT_PUBLIC_ANALYTICS_ID");
  assert.doesNotThrow(() =>
    parse({ NEXT_PUBLIC_ANALYTICS_ID: "abc" }, { mode: "development" }),
  );
});

test("Stripe must be a publishable key", () => {
  expectIssues(
    { ...validProduction, NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "test-mode-key-without-a-publishable-prefix" },
    "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY",
  );
});

test("the Sentry DSN is optional, but a placeholder or a project URL is refused", () => {
  // Absent is the normal pre-launch state and must not fail the gate.
  assert.doesNotThrow(() => parse(validProduction));
  assert.equal(parse(validProduction).sentry.dsn, null);

  const good = "https://0123456789abcdef0123456789abcdef@o1.ingest.sentry.io/42";
  assert.equal(parse({ ...validProduction, SENTRY_DSN: good }).sentry.dsn, good);

  expectIssues(
    {
      ...validProduction,
      SENTRY_DSN: "https://replace_me@o1.ingest.sentry.io/42",
    },
    "SENTRY_DSN",
  );
  // A project URL: accepted by the SDK, drops every event, looks healthy.
  expectIssues(
    { ...validProduction, SENTRY_DSN: "https://o1.ingest.sentry.io/42" },
    "SENTRY_DSN",
  );
  expectIssues(
    {
      ...validProduction,
      SENTRY_DSN: "http://0123456789abcdef@sentry.local:9000/7",
    },
    "SENTRY_DSN",
  );
});

test("a display rate needs a valid, recent date", () => {
  expectIssues(
    omit(validProduction, "EUR_TO_RON_DISPLAY_RATE_DATE"),
    "EUR_TO_RON_DISPLAY_RATE_DATE",
  );

  expectIssues(
    { ...validProduction, EUR_TO_RON_DISPLAY_RATE_DATE: "2025-01-01" },
    "EUR_TO_RON_DISPLAY_RATE_DATE",
  );
  expectIssues(
    { ...validProduction, EUR_TO_RON_DISPLAY_RATE_DATE: "2027-01-01" },
    "EUR_TO_RON_DISPLAY_RATE_DATE",
  );
  expectIssues(
    { ...validProduction, EUR_TO_RON_DISPLAY_RATE_DATE: "01-11-2026" },
    "EUR_TO_RON_DISPLAY_RATE_DATE",
  );
});

test("without a reference date the format is checked but recency is not", () => {
  // Render paths must not read the clock (Next.js blocks it during prerender),
  // so they omit `now`; only the deployment gate enforces staleness.
  const env = parseDeploymentEnv(
    { ...validProduction, EUR_TO_RON_DISPLAY_RATE_DATE: "2025-01-01" },
    { mode: "production" },
  );

  assert.deepEqual(env.currency, { rate: 4.6, rateDate: "2025-01-01" });

  assert.throws(
    () =>
      parseDeploymentEnv(
        { ...validProduction, EUR_TO_RON_DISPLAY_RATE_DATE: "not-a-date" },
        { mode: "production" },
      ),
    EnvironmentError,
  );
});

test("a malformed rate is rejected instead of silently dropped", () => {
  expectIssues(
    { ...validProduction, EUR_TO_RON_DISPLAY_RATE: "abc" },
    "EUR_TO_RON_DISPLAY_RATE",
  );
  expectIssues(
    { ...validProduction, EUR_TO_RON_DISPLAY_RATE: "0" },
    "EUR_TO_RON_DISPLAY_RATE",
  );
});

test("chat destinations must be well formed in production", () => {
  expectIssues(
    { ...validProduction, WHATSAPP_BUSINESS_PHONE: "0712 345 678" },
    "WHATSAPP_BUSINESS_PHONE",
  );
  expectIssues(
    { ...validProduction, MESSENGER_PAGE_USERNAME: "https://m.me/forma" },
    "MESSENGER_PAGE_USERNAME",
  );
});

test("development hides malformed chat destinations instead of failing", () => {
  const env = parse(
    { WHATSAPP_BUSINESS_PHONE: "not-a-number", MESSENGER_PAGE_USERNAME: "x!" },
    { mode: "development" },
  );

  assert.deepEqual(env.chat, { whatsappPhone: null, messengerPage: null });
});

test("the Google reviews pair must arrive together and be real", () => {
  // Half a pair is a typo, not a half-on band.
  expectIssues({ ...validProduction, GOOGLE_PLACE_ID: "ChIJ1234567890abc" }, "GOOGLE_PLACES_API_KEY");
  expectIssues({ ...validProduction, GOOGLE_PLACES_API_KEY: "AIza0123456789abcdefghijklmnop" }, "GOOGLE_PLACE_ID");
  expectIssues(
    { ...validProduction, GOOGLE_PLACE_ID: "ChIJ1234567890abc", GOOGLE_PLACES_API_KEY: "AIza_replace_me" },
    "GOOGLE_PLACES_API_KEY",
  );
  expectIssues(
    { ...validProduction, GOOGLE_PLACE_ID: "../../etc/passwd", GOOGLE_PLACES_API_KEY: "AIza0123456789abcdefghijklmnop" },
    "GOOGLE_PLACE_ID",
  );
});

test("a complete Google pair is parsed, with the v1 prefix stripped", () => {
  const env = parse({
    ...validProduction,
    GOOGLE_PLACE_ID: "places/ChIJ1234567890abc",
    GOOGLE_PLACES_API_KEY: "AIza0123456789abcdefghijklmnop",
  });

  assert.deepEqual(env.googleReviews, {
    apiKey: "AIza0123456789abcdefghijklmnop",
    placeId: "ChIJ1234567890abc",
    baseUrl: null,
  });

  // Unconfigured is off, not broken.
  assert.equal(parse(validProduction).googleReviews, null);
});

test("the Places stub origin is development-only and loopback-only", () => {
  const pair = {
    GOOGLE_PLACE_ID: "ChIJ1234567890abc",
    GOOGLE_PLACES_API_KEY: "AIza0123456789abcdefghijklmnop",
  };

  const stub = parseDeploymentEnv(
    { ...pair, GOOGLE_PLACES_BASE_URL: "http://127.0.0.1:4555" },
    { mode: "development" },
  );
  assert.equal(stub.googleReviews?.baseUrl, "http://127.0.0.1:4555");

  // Production always talks to Google, whatever the variable says.
  const production = parse({
    ...validProduction,
    ...pair,
    GOOGLE_PLACES_BASE_URL: "http://127.0.0.1:4555",
  });
  assert.equal(production.googleReviews?.baseUrl, null);

  // A non-loopback host in development is ignored rather than trusted.
  const remote = parseDeploymentEnv(
    { ...pair, GOOGLE_PLACES_BASE_URL: "http://stub.example.test" },
    { mode: "development" },
  );
  assert.equal(remote.googleReviews?.baseUrl, null);
});

test("requireMedusa enforces credentials even in development", () => {
  const base = { NEXT_PUBLIC_SITE_URL: "http://localhost:3000" };

  assert.equal(parseDeploymentEnv(base, { mode: "development" }).medusa, null);

  assert.throws(
    () => parseDeploymentEnv(base, { mode: "development", requireMedusa: true }),
    EnvironmentError,
  );
});

test("errors aggregate every problem instead of failing on the first", () => {
  try {
    parse({
      MEDUSA_BACKEND_URL: "http://api.forma.example",
      MEDUSA_PUBLISHABLE_KEY: "pk_replace_me",
    });
    assert.fail("expected an EnvironmentError");
  } catch (error) {
    assert.ok(error instanceof EnvironmentError);
    assert.ok(error.issues.length >= 3, `expected several issues, got ${error.issues.length}`);
  }
});

// --- search ----------------------------------------------------------------

test("search needs both a host and a key; either alone is not a deployment", () => {
  expectIssues(omit(validProduction, "MEILISEARCH_API_KEY"), "MEILISEARCH_API_KEY");

  expectIssues(
    { ...omit(validProduction, "MEILISEARCH_HOST"), MEILISEARCH_API_KEY: "ms_0123456789abcdef" },
    "MEILISEARCH_API_KEY",
  );
});

test("production rejects a placeholder Meilisearch key", () => {
  expectIssues({ ...validProduction, MEILISEARCH_API_KEY: "placeholder-key-0123456789" }, "MEILISEARCH_API_KEY");
});

test("development treats a placeholder key as search disabled, not a crash", () => {
  const env = parseDeploymentEnv(
    { MEILISEARCH_HOST: "http://localhost:7700", MEILISEARCH_API_KEY: "placeholder-key-0123456789" },
    { mode: "development" },
  );

  assert.equal(env.search.meilisearchHost, "http://localhost:7700");
  assert.equal(env.search.meilisearchApiKey, null);
});

test("development accepts a real loopback Meilisearch key", () => {
  const env = parseDeploymentEnv(
    { MEILISEARCH_HOST: "http://localhost:7700", MEILISEARCH_API_KEY: "dev-key-0123456789" },
    { mode: "development" },
  );

  assert.equal(env.search.meilisearchApiKey, "dev-key-0123456789");
});

test("the public subset exposes only browser-safe values", () => {
  const publicEnv = parsePublicEnv(validProduction, { mode: "production" });

  assert.equal(publicEnv.medusaPublishableKey, "pk_0123456789abcdef");
  assert.equal(publicEnv.siteUrl, "https://forma.example");
  assert.equal("whatsappPhone" in publicEnv, false);
});
