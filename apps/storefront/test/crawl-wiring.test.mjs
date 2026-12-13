import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

/**
 * The crawl switch has two halves — `robots.txt` and the `X-Robots-Tag` header —
 * and both are written by `next build` (robots is prerendered; next.config's
 * header rules land in routes-manifest.json, which `next start` serves verbatim).
 *
 * So the switch is a build argument, and the failure this pins is the one that
 * shipped: compose passed `SITE_INDEXABLE` as a build arg while
 * `Dockerfile.storefront` never declared it. Docker drops an undeclared arg
 * silently, `next build` ran with it unset, and the site was permanently
 * `Disallow: /` no matter what `deploy/.env` said — a launch step that could not
 * work. The second half of the same mistake was a runtime copy in the compose
 * service env, which read like a working switch and did nothing.
 */
const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..", "..");
const read = (path) => readFileSync(join(repo, path), "utf8");

const dockerfile = read("deploy/Dockerfile.storefront");
const compose = read("deploy/docker-compose.yml");
const nextConfig = readFileSync(join(here, "..", "next.config.ts"), "utf8");

test("the image declares the crawl build arg it is given", () => {
  assert.match(dockerfile, /^ARG SITE_INDEXABLE=/m);
  // Declared is not enough: it must also reach the build environment, or
  // `next build` sees the Docker default and the arg is decoration.
  assert.match(dockerfile, /^\s+SITE_INDEXABLE=\$SITE_INDEXABLE/m);
});

test("the switch is passed in exactly one place, and it is the build", () => {
  const lines = compose.split("\n").filter((line) => /^\s*SITE_INDEXABLE:/.test(line));
  assert.equal(lines.length, 1, "one switch, or a runtime copy reads as a second");
  assert.match(lines[0], /\$\{SITE_INDEXABLE:-false\}/);
});

test("next.config reads the switch at build time, where its rules are frozen", () => {
  assert.match(nextConfig, /process\.env\.SITE_INDEXABLE/);
  // The comment must not promise runtime behaviour the framework does not give.
  assert.doesNotMatch(nextConfig, /runtime half/i);
});
