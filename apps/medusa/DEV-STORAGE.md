# Private storage in development

R2 is the production target, but access is not available yet. The private media
pipeline is S3-compatible and entirely environment-driven, so a local S3 gateway
stands in until then. **Switching to R2 is an `.env` change plus a re-run of the
probes — no code.**

## What runs here

| Piece | Value |
| --- | --- |
| Gateway | [versitygw](https://github.com/versity/versitygw) v1.11.0, POSIX backend |
| Address | `http://127.0.0.1:9100` |
| Buckets | `forma-upload-staging`, `forma-upload-quarantine` (both private) |
| Versioning | enabled on both (`--versioning-dir`) |
| CORS (staging) | `http://localhost:3000`, `http://127.0.0.1:3000`; `PUT, GET, HEAD`; headers `content-type, if-none-match, x-amz-*`. **The Admin origin matters too** (`http://localhost:9000` here, `https://api.3dprintstudio.ro` in production): the commission board's "Upload proof" PUTs straight to the bucket from the Admin page (`§12 B-1`), so an R2 private bucket needs that origin in its CORS rule as well as the storefront's. versitygw answers permissive CORS here, which is why no flag appears below. |
| Data | `~/.local/share/forma-dev-storage/{versity-gw,versity-versions}` — outside the repo, so no upload ever lands in git |

Start and stop it with the scripts beside the data:

```bash
~/.local/share/forma-dev-storage/start.sh   # foreground; use a background shell
~/.local/share/forma-dev-storage/stop.sh
```

The gateway is **not** durable infrastructure: it is a directory and a process.
If it is not running, uploads answer `MEDIA_NOT_CONFIGURED` and the reconciler
reports every live asset as dangling — which is the honest answer, not a bug.

## Environment

`apps/medusa/.env` (untracked) carries the dev values:

```
R2_PRIVATE_ENDPOINT=http://127.0.0.1:9100
R2_PRIVATE_REGION=us-east-1        # the gateway refuses "auto"; R2 wants auto
R2_UPLOAD_STAGING_BUCKET=forma-upload-staging
R2_UPLOAD_QUARANTINE_BUCKET=forma-upload-quarantine
R2_UPLOAD_STAGING_ACCESS_KEY_ID / _SECRET_ACCESS_KEY
R2_UPLOAD_QUARANTINE_ACCESS_KEY_ID / _SECRET_ACCESS_KEY
R2_DOWNLOAD_SIGNER_ACCESS_KEY_ID / _SECRET_ACCESS_KEY
R2_WORKER_ACCESS_KEY_ID / _SECRET_ACCESS_KEY
```

Two differences from R2 that are deliberate and dev-only:

1. **One root credential fills all four slots.** versitygw's IAM users are not
   provisioned here, so the staging/quarantine/signer/worker split exists in the
   code but is not enforced by this bucket. R2 tokens are per-bucket and
   read/write-scoped, so the split is enforced there.
2. **`http://` on loopback.** `CommissionUploadIntentSchema` accepts plain HTTP
   on `127.0.0.1`/`localhost`/`[::1]` only, and `create-upload-intent` refuses a
   non-HTTPS URL when `NODE_ENV=production` (`UPLOAD_URL_INSECURE`). A deployed
   host can therefore never hand a browser a plain HTTP upload URL.

## Why the S3 client is configured the way it is

Two AWS SDK v3 defaults break presigned browser uploads against strict servers,
and both were found by running this gateway:

- **`requestChecksumCalculation: "WHEN_REQUIRED"`** — by default the SDK bakes a
  flexible-checksum header into the presigned URL, computed over an empty body.
  The bucket answers `400 BadDigest` on every upload, which looks like a signing
  bug. R2 is widely reported to hit the same failure.
- **`unhoistableHeaders: new Set(["x-amz-meta-intent"])`** — without it the SDK
  hoists `x-amz-meta-*` into the query string and drops it from `SignedHeaders`.
  The object then lands with no `intent` metadata and `finalize` refuses it as
  `INTENT_TOKEN_MISMATCH`.

Both live in `src/lib/media/storage.ts` and `src/lib/media/download-signer.ts`.

## Verifying

```bash
pnpm --dir apps/medusa verify:object-existence      # fixtures + the live DB/bucket comparison
pnpm --dir apps/medusa verify:commissions           # includes the delete/retention paths
```

`verify:object-existence`'s live half now runs (it used to skip while the
endpoint was a placeholder): it pages `commission_asset`, lists both buckets and
must answer `live: the database and the private buckets agree`.

The end-to-end proof used a throwaway `medusa exec` script that drove exactly
what a browser does — presigned PUT, `finalize`, a worker result, the proxied
`GET` (200 with the same bytes) and `DELETE` on request — then read the
reconciler. Reproduce it by rebuilding that probe if the pipeline changes; the
committed verifiers cover everything except the real byte round trip.

## Switching to R2

1. Create both buckets (private) and enable **object versioning** on each.
2. Staging lifecycle rule: delete objects 1 day after creation. Quarantine gets
   none — deletion there is the tombstone sweep, not a lifecycle rule.
3. Staging CORS: the storefront origins, `PUT`, headers `content-type`,
   `if-none-match`, `x-amz-meta-intent`. **Add the Admin origin too**
   (`https://api.3dprintstudio.ro` in production) — measured 2026-12-12, the
   deployed rule allows the storefront (`204` with `allow-origin`) and answers the
   Admin origin with `403` and no CORS headers, which is the whole of §12 B-4.
4. Four API tokens, each scoped to one bucket: staging (read+write), quarantine
   (read+write), download signer (read), worker (read). The reconciler's
   `list`/`purge` need list + delete + version permissions, which read+write
   includes.
5. Replace the twelve `R2_*` values in `apps/medusa/.env`; set
   `R2_PRIVATE_REGION=auto` and an `https://` endpoint.
6. Restart Medusa and re-run `verify:object-existence`, then the end-to-end
   upload probe and a browser upload from the storefront.

Until then, R2-specific behaviour (its own SigV4 quirks, its versioning beta and
its lifecycle executor) is unproven — that is item 2330 in PLAN.md.
