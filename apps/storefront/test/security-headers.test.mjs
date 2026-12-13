// Pins the storefront response-header policy (PLAN.md §8.7.3 L, D-81).
//
// The reason the script policy carries 'unsafe-inline' instead of a nonce is in
// `src/lib/security/headers.ts`: PPR and nonces are mutually exclusive in Next
// 16, and PPR is what the performance budgets were measured on. These cases
// exist so a later "tighten this" change has to move the decision, not just the
// string.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildStorefrontCsp,
  storefrontSecurityHeaders,
} from "../src/lib/security/headers.ts";

const PROD = {
  isProduction: true,
  siteUrl: "https://www.3dprintstudio.ro",
  medusaUrl: "https://api.3dprintstudio.ro",
  assetBaseUrl: "https://assets.example.test",
};

const DEV = {
  isProduction: false,
  siteUrl: "http://localhost:3000",
  medusaUrl: "http://localhost:9000",
};

test("production CSP closes the directives a bare default-src leaves open", () => {
  const csp = buildStorefrontCsp(PROD);
  for (const directive of [
    "default-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "upgrade-insecure-requests",
  ]) {
    assert.ok(csp.includes(directive), `missing ${directive}`);
  }
});

test("production CSP allows the three remote origins the shop actually uses", () => {
  const csp = buildStorefrontCsp(PROD);
  assert.match(csp, /script-src[^;]*https:\/\/js\.stripe\.com/);
  assert.match(csp, /frame-src[^;]*https:\/\/js\.stripe\.com/);
  assert.match(csp, /frame-src[^;]*https:\/\/hooks\.stripe\.com/);
  assert.match(csp, /connect-src[^;]*https:\/\/api\.stripe\.com/);
  assert.match(csp, /script-src[^;]*https:\/\/challenges\.cloudflare\.com/);
  assert.match(csp, /frame-src[^;]*https:\/\/challenges\.cloudflare\.com/);
});

test("connect-src contains the browser-facing Medusa origin, not the internal hop", () => {
  const csp = buildStorefrontCsp(PROD);
  assert.match(csp, /connect-src[^;]*https:\/\/api\.3dprintstudio\.ro/);
  assert.doesNotMatch(csp, /http:\/\/medusa:9000/);
});

test("the asset bucket is allowed for images only", () => {
  const csp = buildStorefrontCsp(PROD);
  assert.match(csp, /img-src[^;]*https:\/\/assets\.example\.test/);
  assert.doesNotMatch(csp, /script-src[^;]*assets\.example\.test/);
});

test("the private upload endpoint is reachable, because the browser PUTs the bytes", () => {
  // The uploader does not proxy through this server: it takes one presigned URL
  // and PUTs the file itself, so `connect-src` has to name that origin or the
  // request never leaves the page (E2E journey 2, 2026-12-12).
  const csp = buildStorefrontCsp({
    ...PROD,
    privateStorageUrl: "https://account.r2.cloudflarestorage.com/forma-upload-staging",
  });
  assert.match(csp, /connect-src[^;]*https:\/\/account\.r2\.cloudflarestorage\.com/);
  // The path is not a source expression; only the origin is emitted.
  assert.doesNotMatch(csp, /forma-upload-staging/);
});

test("a malformed private endpoint adds nothing rather than a broken source", () => {
  const withBroken = buildStorefrontCsp({ ...PROD, privateStorageUrl: "javascript:alert(1)" });
  assert.doesNotMatch(withBroken, /javascript:/);
  assert.equal(withBroken, buildStorefrontCsp(PROD));
});

test("production has no eval and no nonce; PPR owns that tradeoff (D-81)", () => {
  const csp = buildStorefrontCsp(PROD);
  assert.doesNotMatch(csp, /unsafe-eval/);
  assert.doesNotMatch(csp, /nonce-/);
  assert.match(csp, /script-src[^;]*'unsafe-inline'/);
});

test("the dev policy adds eval for the dev server and never HSTS", () => {
  const csp = buildStorefrontCsp(DEV);
  assert.match(csp, /script-src[^;]*'unsafe-eval'/);
  assert.doesNotMatch(csp, /upgrade-insecure-requests/);
  assert.match(csp, /connect-src[^;]*http:\/\/localhost:9000/);

  const headers = storefrontSecurityHeaders(DEV);
  assert.ok(!headers.some((header) => header.key === "Strict-Transport-Security"));
});

test("every response carries the baseline, production adds HSTS without preload", () => {
  const dev = storefrontSecurityHeaders(DEV);
  for (const key of [
    "Content-Security-Policy",
    "X-Content-Type-Options",
    "Referrer-Policy",
    "Cross-Origin-Opener-Policy",
    "Permissions-Policy",
  ]) {
    assert.ok(dev.some((header) => header.key === key), `missing ${key}`);
  }

  const prod = storefrontSecurityHeaders(PROD);
  const hsts = prod.find((header) => header.key === "Strict-Transport-Security");
  assert.equal(hsts?.value, "max-age=63072000; includeSubDomains");
  assert.ok(!hsts.value.includes("preload"));

  const permissions = prod.find((header) => header.key === "Permissions-Policy");
  assert.match(permissions.value, /payment=\(self "https:\/\/js\.stripe\.com"\)/);
});

test("a malformed origin is dropped rather than emitted as a broken source", () => {
  const csp = buildStorefrontCsp({
    isProduction: true,
    medusaUrl: "not a url",
    assetBaseUrl: "javascript:alert(1)",
  });
  assert.doesNotMatch(csp, /javascript:/);
  assert.match(csp, /connect-src 'self' https:\/\/api\.stripe\.com/);
});
