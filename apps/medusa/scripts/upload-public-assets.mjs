#!/usr/bin/env node
/**
 * Upload the storefront's public product renders to the public asset bucket.
 *
 * The bucket is S3-compatible (Supabase storage for development, R2 in
 * production). Keys mirror the storefront paths (`renders/<file>.jpg`) so a
 * seeded product URL and a local `/renders/...` URL name the same object.
 *
 * Usage (from apps/medusa):
 *   node --env-file=.env scripts/upload-public-assets.mjs --dry-run
 *   node --env-file=.env scripts/upload-public-assets.mjs --apply
 *
 * Never prints credentials. Skips objects that already exist with the same
 * byte length so a re-run is cheap and safe.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { S3Client, HeadObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";

const args = new Set(process.argv.slice(2));
const apply = args.has("--apply");
const dryRun = !apply;

const required = [
  "R2_PUBLIC_ENDPOINT",
  "R2_PUBLIC_BUCKET",
  "R2_PUBLIC_ACCESS_KEY_ID",
  "R2_PUBLIC_SECRET_ACCESS_KEY",
];
const missing = required.filter((key) => !process.env[key]?.trim());
if (missing.length) {
  console.error(`upload-public-assets: missing ${missing.join(", ")}`);
  process.exit(2);
}

const CONTENT_TYPES = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".glb": "model/gltf-binary",
};

const sourceDir = resolve(
  process.env.PUBLIC_ASSET_SOURCE_DIR ??
    new URL("../../storefront/public/renders", import.meta.url).pathname,
);
const keyPrefix = (process.env.PUBLIC_ASSET_KEY_PREFIX ?? "renders").replace(/^\/+|\/+$/g, "");

const client = new S3Client({
  region: process.env.R2_PUBLIC_REGION ?? "auto",
  endpoint: process.env.R2_PUBLIC_ENDPOINT,
  // Supabase and B2 both work path-style; set explicitly so the key path is
  // `/<bucket>/<key>` regardless of DNS-style support.
  forcePathStyle: process.env.R2_PUBLIC_FORCE_PATH_STYLE !== "false",
  credentials: {
    accessKeyId: process.env.R2_PUBLIC_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_PUBLIC_SECRET_ACCESS_KEY,
  },
});

let files;
try {
  files = (await readdir(sourceDir)).filter((name) =>
    Object.hasOwn(CONTENT_TYPES, extname(name).toLowerCase()),
  );
} catch (error) {
  console.error(`upload-public-assets: cannot read ${sourceDir}: ${error.message}`);
  process.exit(2);
}

if (files.length === 0) {
  console.error(`upload-public-assets: no uploadable files in ${sourceDir}`);
  process.exit(2);
}

let uploaded = 0;
let skipped = 0;
let failed = 0;

for (const name of files.sort()) {
  const path = join(sourceDir, name);
  const key = `${keyPrefix}/${name}`;
  const contentType = CONTENT_TYPES[extname(name).toLowerCase()];
  const { size } = await stat(path);

  try {
    const head = await client.send(
      new HeadObjectCommand({ Bucket: process.env.R2_PUBLIC_BUCKET, Key: key }),
    );
    if (head.ContentLength === size) {
      skipped += 1;
      continue;
    }
  } catch {
    // A missing object is the normal first-run path.
  }

  if (dryRun) {
    console.log(`would upload ${key} (${size} bytes, ${contentType})`);
    uploaded += 1;
    continue;
  }

  try {
    await client.send(
      new PutObjectCommand({
        Bucket: process.env.R2_PUBLIC_BUCKET,
        Key: key,
        Body: await readFile(path),
        ContentType: contentType,
        CacheControl: "public, max-age=31536000, immutable",
      }),
    );
    uploaded += 1;
  } catch (error) {
    failed += 1;
    console.error(
      `upload failed for ${key}: ${error.name ?? "Error"}: ${String(error.message ?? "").slice(0, 200)}`,
    );
  }
}

console.log(
  `upload-public-assets: ${dryRun ? "dry run — " : ""}${uploaded} uploaded, ${skipped} unchanged, ${failed} failed (of ${files.length})`,
);

if (failed > 0) process.exitCode = 1;
