# @forma/private-media-worker

Private media worker for FORMA commissions (PLAN.md §9.6, Phase 3).

One job = one quarantined image → verify → scan → decode → re-encode → bounded
result document. The worker never writes to Medusa's database, never sees an
admin token, and never receives a customer filename.

This package covers **source photographs and staff proofs**. Mesh parsing
(STL/OBJ/3MF) lands here in Phase 4 and must run under gVisor (`runsc`), not in the
process boundary described below.

Do not store customer photographs or uploaded files in this repository.

## Pipeline

```
BullMQ job (Redis)
      │  job_id, asset_id, kind, object_key, sha256, bytes, declared content type
      ▼
supervisor (this process, holds the one R2 credential)
  1. validate the job with a strict schema              → E_JOB
  2. re-validate the key shape and owner prefix         → E_KEY
  3. extension ↔ declared Content-Type                  → E_MIME
  4. claimed size above 20 MiB                          → E_SIZE
  5. stream the quarantined object, hashing on the fly  → E_STORE / E_SIZE / E_CHECKSUM
  6. magic bytes must match the declared format         → E_MAGIC
  7. ClamAV INSTREAM over the original bytes            → E_INFECTED / E_SCAN / E_SCAN_TIMEOUT
  8. hand the bytes to the isolated child               → E_* from the child
      │  read-only input file, one writable output file, scrubbed env, SIGKILL at 15 s
      ▼
  normalized WebP preview + versioned JSON result
 9. PUT the preview to the job's presigned derivative key → E_PREVIEW_UPLOAD (fail-soft)
      │  one key, one content type, bounded timeout; no signing credential in the worker
      ▼
result document (`preview_key` or null) → Medusa
```

Every outcome is a `MediaResult` document (`schema_version: 1`) with a stable
`reason` code and a `retryable` flag. A rejected file is a normal result, not an
exception, and the handler never throws for bad input — BullMQ `attempts` is 1 on
purpose, because the attempt budget belongs to Medusa's `parse_attempt_count`
(PLAN.md §8.7.3 B: at most three jobs).

`E_STORE`, `E_SCAN`, `E_SCAN_TIMEOUT`, and `E_TIMEOUT` are the only retryable
codes. Everything else is a property of the file or the message.

## Limits (PLAN.md §9.6)

| Limit | Value |
| --- | --- |
| Accepted formats | JPEG, PNG, WebP (magic bytes, not extension) |
| Source size | ≤ 20 MiB |
| Decoded size | ≤ 40 megapixels, ≤ 65 000 px per side |
| Frames | single frame only; animated/stacked files rejected |
| Preview | WebP, longest edge ≤ 3 000 px, ≤ 8 MiB, quality 82 |
| Wall clock | ≤ 15 s per decode, then SIGKILL |
| Metadata | EXIF, GPS, ICC, orientation and density stripped, verified after encoding |

They live in `src/image-limits.ts` as constants, not configuration: raising them
is a resource/security decision, not a deployment knob.

## Configuration

Read once at boot; production refuses plaintext Redis. Values are never logged.

| Variable | Required | Notes |
| --- | --- | --- |
| `REDIS_URL` | yes | `rediss://` in production |
| `QUEUE_NAME` | no | default `forma-private-media-quarantine` |
| `WORKER_CONCURRENCY` | no | default 2, max 8 |
| `R2_PRIVATE_ENDPOINT` | yes | https only |
| `R2_PRIVATE_REGION` | no | default `auto` (R2); B2 takes its region |
| `R2_UPLOAD_QUARANTINE_BUCKET` | yes | the one bucket this worker may read |
| `R2_WORKER_ACCESS_KEY_ID` / `R2_WORKER_SECRET_ACCESS_KEY` | yes | read-only quarantine credential |
| `CLAMAV_HOST` / `CLAMAV_PORT` | no | default `127.0.0.1:3310` |
| `CLAMAV_TIMEOUT_MS` | no | default 10 000, max 30 000 |
| `MEDUSA_RESULT_URL` | yes | the sink, `…/internal/custom/media/results`; https, or http on loopback |
| `MEDIA_RESULT_KEY_ID` | yes | 1–32 of `A-Za-z0-9_-`; Medusa holds the keyring |
| `MEDIA_RESULT_SECRET` | yes | ≥32 characters, no whitespace; never logged |
| `MEDIA_RESULT_TIMEOUT_MS` | no | default 10 000, max 30 000 |

Boot is fail-closed: invalid config, an unreachable `clamd`, or a failed decoder
probe stops the process before it consumes a single job.

## Run

```bash
pnpm --filter @forma/private-media-worker typecheck
pnpm --filter @forma/private-media-worker test      # node --test, no services needed
pnpm --filter @forma/private-media-worker build
pnpm --filter @forma/private-media-worker dev       # or: start, from dist
```

`Dockerfile` builds a two-stage image that runs as UID 10001. Mount a tmpfs at
`/tmp` (noexec, nosuid, ~768 MB) and keep the root filesystem read-only.

## Preview derivative

The normalized WebP is the marketing derivative (D-39). Medusa mints a presigned
PUT at finalize and carries it in the job as `preview_put` (`key`, `url`,
`headers`, `expires_at`); the worker signs nothing and holds no storage write
credential. After a clean normalization the supervisor PUTs the preview bytes to
that URL with the headers from the job — `content-type: image/webp` and
`if-none-match: *` are guaranteed — under a 10 s abort budget.

The upload is **fail-soft**: a refusal, a network error or a timeout logs
`E_PREVIEW_UPLOAD` (never the URL, the key or the bytes) and the result still
reaches Medusa with `preview_key: null`, because the scan verdict is not in
doubt. A rejected scan never uploads. The bytes stay inside the supervisor —
they are never written into the result document, delivered, or logged.

## Result delivery

Every finished document is POSTed to Medusa's internal sink before the job counts
as done: HMAC-SHA256 over the exact body bytes plus key id, epoch-ms timestamp and
a single-use nonce (`src/result-client.ts`). A `409 RESULT_REPLAYED` means an
earlier attempt landed and its answer was lost, so it counts as success; a 4xx is
final and fails the job; a 5xx, a timeout or a network error is retried three
times with a fresh nonce each time. The document carries no signed URL and no
bytes; the only object name it reports is `preview_key`, which Medusa keeps
server-side. A delivery failure leaves the asset in `processing` for the expiry
sweep — never silently `available`.

## Tests

`test/*.test.mjs` covers the limits, env rules, key shape, the clamd INSTREAM
framing/verdicts (against a fake daemon over TCP), real sharp normalisation
(EXIF stripping, orientation, downscale, 42 MP rejection, truncated input),
the sandbox boundary (env allowlist, timeout kill, temp-dir cleanup), the
whole job state machine with injected store/scanner/sandbox, and the preview PUT
against a stubbed fetch (exact URL and headers, fail-soft failure, bounded
timeout, and a rejected scan that never uploads).

The S3 store was verified once by hand against the B2 bucket already configured
for public assets: a 3.6 MB object streamed with a digest identical to an
independent download, `maxBytes` → `E_SIZE`, wrong digest → `E_CHECKSUM`,
missing key → `E_STORE`.

## Not wired yet (deliberately)

- **Publish gate.** The derivative is uploaded and reported as `preview_key`;
  Medusa owns the marketing-consent gate that turns it into
  `public_derivative_key`. The worker never publishes.
- **Quarantine bucket.** `R2_UPLOAD_QUARANTINE_*` / `R2_WORKER_*` are still
  placeholders in `apps/medusa/.env`; the buckets are created with that pipeline.
- **Redis.** No live queue run yet on this checkout (no local Redis); the handler
  itself is covered by tests.
- **Container image.** `Dockerfile` is authored but not built here — the local
  Docker socket is not accessible to this user.
- **Mesh parsing.** Phase 4; requires `runsc` isolation per §8.7.3 E1.
