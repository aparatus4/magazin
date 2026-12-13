import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { PUBLIC_ENV_ALLOWLIST } from "../src/lib/env/schema.ts";

/**
 * Where the storefront's public values have to exist — and it is two places, not
 * one.
 *
 * `next build` inlines a `process.env.NEXT_PUBLIC_X` *member* expression. The
 * storefront's env schema reads every one of them through a computed lookup
 * (`raw[key]`, with `key` taken from the schema's own shape), which the build
 * never rewrites — measured on a production build: not one of 1,836 built text
 * files carried the Stripe key, while the variable name was still read from
 * `process.env` inside four server chunks.
 *
 * So a value supplied only as an image build argument is **null in the running
 * container**. That is what shipped: the deployed box's storefront had no
 * `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` in its environment, its checkout rendered
 * "card payment not configured", and the commission form had no Turnstile widget
 * to solve — while `verify:env` was right about it and every health check passed
 * (D-89). The fix is the runtime environment block; this test is what keeps a
 * later "those are build args, they don't belong there" edit from reviving it.
 */
const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..", "..");
const read = (path) => readFileSync(join(repo, path), "utf8");

const compose = read("deploy/docker-compose.yml");
const dockerfile = read("deploy/Dockerfile.storefront");
const envExample = read("deploy/.env.example");

/** The `storefront:` service's own block, up to the next 2-space service key. */
const serviceBlock = (name) => {
  const start = compose.indexOf(`\n  ${name}:\n`);
  assert.notEqual(start, -1, `the ${name} service is missing from the compose file`);
  const rest = compose.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[a-z][a-z0-9-]*:\n/);
  return next === -1 ? rest : rest.slice(0, next + 2);
};

const storefront = serviceBlock("storefront");
const buildArgs = (() => {
  const argsAt = storefront.indexOf("\n      args:\n");
  const envAt = storefront.indexOf("\n    environment:\n");
  assert.notEqual(argsAt, -1, "the storefront build has no args block");
  assert.notEqual(envAt, -1, "the storefront service has no environment block");
  assert.ok(argsAt < envAt, "the build args come before the environment block");
  return {
    args: storefront.slice(argsAt, envAt),
    environment: storefront.slice(envAt),
  };
})();

const hasKey = (section, name) =>
  new RegExp(`^\\s+${name}:`, "m").test(section);

test("every public value the app can read is in the container's environment", () => {
  for (const name of PUBLIC_ENV_ALLOWLIST) {
    assert.ok(
      hasKey(buildArgs.environment, name),
      `${name} is read at runtime by the env schema, so it must be in the ` +
        `storefront service's environment block — not only in the build args`,
    );
  }
});

test("the public values are build args as well, where prerendering reads them", () => {
  for (const name of PUBLIC_ENV_ALLOWLIST) {
    assert.ok(
      hasKey(buildArgs.args, name),
      `${name} is also used while prerendering, so the image build needs it`,
    );
  }
});

test("the image declares the Stripe key arg and refuses to build without it", () => {
  // Declared is not enough — it has to reach the build environment.
  assert.match(dockerfile, /^ARG NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY$/m);
  assert.match(dockerfile, /^\s+NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=\$NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY/m);

  // The assertion is the switch's default, so a deploy cannot skip it by
  // forgetting to set it.
  assert.match(dockerfile, /^ARG REQUIRE_PUBLIC_STRIPE_KEY=true$/m);

  const assertion = dockerfile
    .split("\n")
    .filter((line) => line.includes("REQUIRE_PUBLIC_STRIPE_KEY") && line.startsWith("RUN"))
    .join("\n");
  // The check rides on the ARG, spans a RUN of its own, and reads the key.
  assert.ok(assertion.length > 0, "no RUN asserts REQUIRE_PUBLIC_STRIPE_KEY");
  const block = dockerfile.slice(dockerfile.indexOf("ARG REQUIRE_PUBLIC_STRIPE_KEY"));
  const run = block.slice(0, block.indexOf("\nRUN pnpm"));
  assert.match(run, /^RUN\s+if \[ "\$REQUIRE_PUBLIC_STRIPE_KEY" = "true" \]/m);
  assert.match(run, /NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY/);
  // Presence and prefix only: a publishable key, never a secret one, and never
  // the value itself in a build log.
  assert.match(run, /pk_test_\*\|pk_live_\*/);
  assert.match(run, /exit 1/);
  assert.doesNotMatch(run, /echo "\$NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY"/);
});

test("the build switch is passed from the deploy, defaulting to on", () => {
  const lines = compose.split("\n").filter((line) => /^\s*REQUIRE_PUBLIC_STRIPE_KEY:/.test(line));
  assert.equal(lines.length, 1, "one switch, passed as a build arg");
  assert.match(lines[0], /\$\{REQUIRE_PUBLIC_STRIPE_KEY:-true\}/);
  assert.ok(
    envExample.includes("REQUIRE_PUBLIC_STRIPE_KEY=true"),
    "deploy/.env.example documents the switch an operator can turn off",
  );
});
