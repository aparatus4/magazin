import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

/**
 * The image refuses to be built without a Stripe publishable key — executed, not
 * just grepped.
 *
 * The Dockerfile's RUN instruction is lifted out of the file and run under `sh`
 * with each candidate value, because a source match would pass for an assertion
 * whose `case` arms are wrong, whose `exit 1` sits in the wrong branch, or which
 * echoes the key into a build log. There is no Docker daemon on this
 * workstation, so this is the honest form of the proof: `[`/`case` are POSIX
 * sh, the same constructs the node:alpine builder runs.
 *
 * The behaviour is the deploy's last line of defence against a shop that cannot
 * take money: with `REQUIRE_PUBLIC_STRIPE_KEY` at its default, an empty key
 * fails the build, a secret key fails the build, and only a publishable key
 * passes. `REQUIRE_PUBLIC_STRIPE_KEY=false` is the documented escape hatch for
 * an image that deliberately has no payment provider.
 */
const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..", "..");
const dockerfile = readFileSync(join(repo, "deploy/Dockerfile.storefront"), "utf8");

const assertion = (() => {
  const lines = dockerfile.split("\n");
  const start = lines.findIndex((line) => /^RUN if \[ "\$REQUIRE_PUBLIC_STRIPE_KEY"/.test(line));
  assert.notEqual(start, -1, "the Dockerfile has no Stripe assertion RUN");
  const body = [];
  for (const line of lines.slice(start)) {
    body.push(line.replace(/^RUN /, "").replace(/\s*\\$/, ""));
    if (/^\s{0,8}fi$/.test(line)) break;
  }
  return body.join("\n");
})();

const run = (require, key) =>
  spawnSync("sh", ["-c", assertion], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "",
      REQUIRE_PUBLIC_STRIPE_KEY: require,
      NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: key,
    },
  });

test("an empty key fails a build that requires one", () => {
  const result = run("true", "");
  assert.equal(result.status, 1, "an empty key must fail the image build");
  assert.match(result.stderr, /NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY is empty/);
  assert.match(result.stderr, /REQUIRE_PUBLIC_STRIPE_KEY=false/);
});

test("a secret key is refused, and its value never reaches the log", () => {
  const secret = "sk_test_0123456789abcdef";
  const result = run("true", secret);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /never belongs in the browser/);
  assert.doesNotMatch(result.stdout + result.stderr, new RegExp(secret));
});

test("a publishable key passes, test mode and live mode alike", () => {
  for (const key of ["pk_test_0123456789abcdef", "pk_live_0123456789abcdef"]) {
    const result = run("true", key);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Stripe publishable key present/);
    // The value is never echoed.
    assert.doesNotMatch(result.stdout + result.stderr, new RegExp(key));
  }
});

test("the escape hatch lets a deliberately payment-less image build", () => {
  const result = run("false", "");
  assert.equal(result.status, 0, result.stderr);
});
