/**
 * `resolveImageSrc` decides what `next/image` is allowed to fetch. The staging
 * defect of 2026-12-11 (F-03) was this function letting the seed's loopback
 * default through, so every deployed product card asked the optimizer for
 * `http://localhost:3000/renders/…` and got a 400.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveImageSrc } from "../src/lib/medusa/mappers/product.ts";

test("a URL on the site's own origin becomes a path", () => {
  process.env.NEXT_PUBLIC_SITE_URL = "https://www.3dprintstudio.ro";
  assert.equal(
    resolveImageSrc("https://www.3dprintstudio.ro/renders/halo-lamp.jpg"),
    "/renders/halo-lamp.jpg",
  );
});

test("the seed's loopback default becomes a path even when the site is public", () => {
  process.env.NEXT_PUBLIC_SITE_URL = "https://www.3dprintstudio.ro";
  assert.equal(
    resolveImageSrc("http://localhost:3000/renders/halo-lamp.jpg"),
    "/renders/halo-lamp.jpg",
  );
  assert.equal(
    resolveImageSrc("http://127.0.0.1:3000/renders/halo-lamp.jpg?v=2"),
    "/renders/halo-lamp.jpg?v=2",
  );
});

test("a loopback URL outside the public renders tree is left alone", () => {
  process.env.NEXT_PUBLIC_SITE_URL = "https://www.3dprintstudio.ro";
  assert.equal(
    resolveImageSrc("http://localhost:9000/store/products/halo-lamp.jpg"),
    "http://localhost:9000/store/products/halo-lamp.jpg",
  );
});

test("a real remote bucket keeps its absolute URL", () => {
  process.env.NEXT_PUBLIC_SITE_URL = "https://www.3dprintstudio.ro";
  assert.equal(
    resolveImageSrc("https://assets.example.test/renders/halo-lamp.jpg"),
    "https://assets.example.test/renders/halo-lamp.jpg",
  );
});

test("relative paths, null and junk are passed through unchanged", () => {
  process.env.NEXT_PUBLIC_SITE_URL = "https://www.3dprintstudio.ro";
  assert.equal(resolveImageSrc("/renders/halo-lamp.jpg"), "/renders/halo-lamp.jpg");
  assert.equal(resolveImageSrc(null), null);
  assert.equal(resolveImageSrc("not a url"), "not a url");
});
