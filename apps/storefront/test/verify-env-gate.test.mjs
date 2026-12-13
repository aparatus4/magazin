import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

/**
 * What the deployment gate prints about a *runtime* value.
 *
 * `forma deploy` and the morning `doctor` both run `verify:env` inside the
 * container, and the line it printed there was a false alarm on every single
 * deploy — it read "Stripe key: not configured" because the value lived only in
 * the image's build arguments (D-89). Two halves are tested here: the container
 * now carries the value, so the honest line is "configured"; and when it really
 * is absent the gate names the consequence instead of implying a setting is
 * unset. The value itself is never printed in either case.
 *
 * The gate is spawned rather than imported because it is a script with a top
 * level: this is the behaviour an operator reads, and it is what the deploy
 * log shows.
 */
const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");

const baseEnv = {
  PATH: process.env.PATH ?? "",
  // A production deployment the schema accepts, so the summary is reached.
  MEDUSA_BACKEND_URL: "https://api.example.test",
  MEDUSA_PUBLISHABLE_KEY: "pk_0123456789abcdef",
  NEXT_PUBLIC_SITE_URL: "https://www.example.test",
};

const runGate = (extra) => {
  const result = spawnSync(process.execPath, ["scripts/verify-env.mjs"], {
    cwd: app,
    env: { ...baseEnv, ...extra },
    encoding: "utf8",
  });
  return { ...result, out: result.stdout ?? "", err: result.stderr ?? "" };
};

test("a key the container carries names its mode, not just 'configured'", () => {
  const gate = runGate({ NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_0123456789abcdef" });

  assert.equal(gate.status, 0, gate.out + gate.err);
  const stripeLine = gate.out.split("\n").find((line) => line.startsWith("  Stripe key"));
  assert.ok(stripeLine, `no Stripe line in the summary:\n${gate.out}`);
  // The line used to read "configured", which is true of a live key and a test
  // one alike — the operator could not tell whether the shop takes money.
  assert.match(stripeLine, /: test — no real payments$/);
  assert.doesNotMatch(stripeLine, /: configured$/);
  assert.match(gate.err, /non-live Stripe key/);
});

test("a live key reads as live and warns about nothing", () => {
  const gate = runGate({ NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_live_0123456789abcdef" });

  assert.equal(gate.status, 0, gate.out + gate.err);
  const stripeLine = gate.out.split("\n").find((line) => line.startsWith("  Stripe key"));
  assert.match(stripeLine, /: live$/);
  assert.doesNotMatch(gate.err, /Stripe/i);
});

test("STRIPE_REQUIRE_LIVE refuses a test key — the launch switch", () => {
  const gate = runGate({
    NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_0123456789abcdef",
    STRIPE_REQUIRE_LIVE: "1",
  });

  assert.equal(gate.status, 1, gate.out + gate.err);
  assert.match(gate.err, /STRIPE_REQUIRE_LIVE=1/);
});

test("an absent key names the consequence instead of the setting", () => {
  const gate = runGate({});

  assert.equal(gate.status, 0, gate.out + gate.err);
  assert.match(gate.out, /Stripe key\s+: missing from this environment/);
  assert.match(gate.err, /NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY is absent/);
  assert.match(gate.err, /card payment not configured/);
});

test("a secret key in a public variable is still a hard failure", () => {
  const gate = runGate({ NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "sk_test_0123456789abcdef" });

  assert.equal(gate.status, 1, gate.out + gate.err);
  assert.match(gate.err, /NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY/);
  assert.match(gate.err, /publishable key/);
  // The reason is printed, never the value.
  assert.doesNotMatch(gate.err, /sk_test_0123456789abcdef/);
});
