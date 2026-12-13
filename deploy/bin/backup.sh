#!/usr/bin/env bash
# Nightly Postgres backup: dump, verify, checksum, upload, prune.
#
# Run by cron (`forma cron install`) or by hand (`forma backup [--upload]`).
# A dump that cannot be listed by pg_restore is deleted, not uploaded — an
# unverified backup is worse than none, because it looks like one.
#
# Retention: local BACKUP_KEEP_DAYS (default 14). Remote copies are pruned only
# when called with --prune-remote, because deleting from a bucket deserves an
# explicit decision.

set -euo pipefail

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${FORMA_ENV_FILE:-$DEPLOY_DIR/.env}"
BACKUP_DIR="$DEPLOY_DIR/backups"

info() { printf '▸ %s\n' "$*"; }
ok()   { printf '✓ %s\n' "$*"; }
die()  { printf '✗ %s\n' "$*" >&2; exit 1; }

[[ -f "$ENV_FILE" ]] || die "no $ENV_FILE"
set -a; . "$ENV_FILE"; set +a

COMPOSE=(docker compose --project-name forma-app --env-file "$ENV_FILE" -f "$DEPLOY_DIR/docker-compose.yml")

upload=0
prune_remote=0
for arg in "$@"; do
  case "$arg" in
    --upload) upload=1 ;;
    --prune-remote) prune_remote=1; upload=1 ;;
    *) die "unknown argument: $arg" ;;
  esac
done
# Upload by default when a bucket is configured; cron should not silently keep
# dumps on the same disk it is protecting against.
if [[ -n "${BACKUP_R2_ENDPOINT:-}" && -n "${BACKUP_R2_BUCKET:-}" ]]; then upload=1; fi

mkdir -p "$BACKUP_DIR"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
out="$BACKUP_DIR/forma-$stamp.dump"

# One default for the object prefix, shared with `forma doctor`: an empty
# BACKUP_R2_PREFIX wrote to `s3://bucket//…` while doctor read `postgres/`, so a
# correct upload and a red doctor line disagreed every morning.
REMOTE_PREFIX="${BACKUP_R2_PREFIX:-postgres}"

info "dumping $POSTGRES_DB"
# The redirection creates the file before pg_dump runs, so a killed dump leaves a
# truncated archive with a fresh mtime — and `forma doctor` reads the newest mtime.
# Delete it here rather than let it pass for a backup.
"${COMPOSE[@]}" exec -T postgres pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
  --format=custom --compress=6 --no-owner > "$out" \
  || { rm -f "$out"; die "pg_dump failed"; }

info "verifying the archive"
# Two checks, because `--list` alone proves syntax, not content: a truncated or
# corrupt archive fails to list and is deleted, and a dump of the *wrong*
# database is caught by the expected tables and by the table count.
#
# Known limit, recorded rather than papered over: `pg_restore --list` emits a
# TABLE DATA entry for every table whether or not it holds a row, so a freshly
# migrated, zero-row database passes this floor. Emptiness is observable where it
# actually matters — the live database, which `doctor` and the storefront's env
# gate read — not inside the archive.
#
# The listing goes to a file, not a variable piped into `grep -q`. With
# `set -o pipefail`, `printf … | grep -q` is a trap: grep exits at its first
# match, printf takes SIGPIPE (141), pipefail reports the pipeline as failed and
# the check reports "no product rows" for an archive that has them. It passed
# while the listing fitted in the 64 KB pipe buffer and started failing on
# 2026-12-12, when the schema outgrew it — every nightly backup was deleted.
listing_file="$(mktemp)"
trap 'rm -f "$listing_file"' EXIT
if ! "${COMPOSE[@]}" exec -T postgres pg_restore --list < "$out" > "$listing_file"; then
  rm -f "$out"
  die "dump failed verification and was deleted"
fi
table_data="$(grep -c 'TABLE DATA public' "$listing_file" || true)"
for table in product customer; do
  if ! grep -q "TABLE DATA public $table " "$listing_file"; then
    rm -f "$out"
    die "dump has no $table rows — wrong or empty database; deleted"
  fi
done
if (( table_data < 10 )); then
  rm -f "$out"
  die "dump lists only $table_data tables with data — wrong or empty database; deleted"
fi
ok "archive lists $table_data tables with data"

sha="$(sha256sum "$out" | cut -d' ' -f1)"
bytes="$(stat -c %s "$out")"
printf '%s  %s\n' "$sha" "$(basename "$out")" > "$out.sha256"
# Integer division twice printed "0 MB" for every dump under a megabyte.
if (( bytes >= 1048576 )); then
  ok "dumped $(( bytes / 1048576 )) MB, sha256 ${sha:0:12}…"
else
  ok "dumped $(( bytes / 1024 )) KB, sha256 ${sha:0:12}…"
fi

if (( upload )); then
  [[ -n "${BACKUP_R2_ENDPOINT:-}" ]] || die "--upload needs BACKUP_R2_ENDPOINT"
  [[ -n "${BACKUP_R2_ACCESS_KEY_ID:-}" && -n "${BACKUP_R2_SECRET_ACCESS_KEY:-}" ]] \
    || die "set BACKUP_R2_ACCESS_KEY_ID and BACKUP_R2_SECRET_ACCESS_KEY in $ENV_FILE"
  # The .env names the pair BACKUP_R2_*, while the aws client reads AWS_*. Export
  # the aliases here so `docker run -e AWS_ACCESS_KEY_ID` (which copies from this
  # process's environment) has something to copy: with the names mismatched it
  # passed an empty value and every upload died with NoCredentialsError, which is
  # why the bucket stayed empty while the doctor line blamed the bucket.
  export AWS_ACCESS_KEY_ID="$BACKUP_R2_ACCESS_KEY_ID"
  export AWS_SECRET_ACCESS_KEY="$BACKUP_R2_SECRET_ACCESS_KEY"
  info "uploading to s3://$BACKUP_R2_BUCKET/$REMOTE_PREFIX/"
  # `-e NAME` with no value: docker copies the variable from this process's
  # environment (exported above), so the secret never appears in the client's argv
  # where any local user can read it from /proc.
  docker run --rm \
    -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY \
    -e AWS_DEFAULT_REGION="${BACKUP_R2_REGION:-auto}" \
    -e AWS_REQUEST_CHECKSUM_CALCULATION=WHEN_REQUIRED \
    -e AWS_S3_ADDRESSING_STYLE=path \
    -v "$BACKUP_DIR:/backup:ro" \
    amazon/aws-cli:latest \
    --endpoint-url "$BACKUP_R2_ENDPOINT" \
    s3 cp "/backup/$(basename "$out")" "s3://$BACKUP_R2_BUCKET/$REMOTE_PREFIX/$(basename "$out")" \
    --only-show-errors
  docker run --rm \
    -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY \
    -e AWS_DEFAULT_REGION="${BACKUP_R2_REGION:-auto}" \
    -e AWS_REQUEST_CHECKSUM_CALCULATION=WHEN_REQUIRED \
    -e AWS_S3_ADDRESSING_STYLE=path \
    -v "$BACKUP_DIR:/backup:ro" \
    amazon/aws-cli:latest \
    --endpoint-url "$BACKUP_R2_ENDPOINT" \
    s3 cp "/backup/$(basename "$out").sha256" "s3://$BACKUP_R2_BUCKET/$REMOTE_PREFIX/$(basename "$out").sha256" \
    --only-show-errors
  ok "uploaded"

  if (( prune_remote )); then
    info "pruning remote dumps older than ${BACKUP_KEEP_DAYS:-14} days"
    cutoff="$(date -u -d "-${BACKUP_KEEP_DAYS:-14} days" +%Y%m%d)"
    # The listing is captured before it is filtered. `grep` exits 1 when nothing
    # matches — a fresh bucket, or a night after everything was pruned — and with
    # `set -e` + `pipefail` that killed the script mid-prune and reported
    # "backup FAILED" for a dump that had already uploaded. A real `s3 ls`
    # failure must still fail the run, so only grep's status is tolerated.
    remote_listing="$(docker run --rm \
      -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY \
      -e AWS_DEFAULT_REGION="${BACKUP_R2_REGION:-auto}" \
      amazon/aws-cli:latest \
      --endpoint-url "$BACKUP_R2_ENDPOINT" \
      s3 ls "s3://$BACKUP_R2_BUCKET/$REMOTE_PREFIX/")"
    remote_keys="$(printf '%s\n' "$remote_listing" | awk '{print $4}' | grep -E '^forma-[0-9]{8}T' || true)"
    while IFS= read -r key; do
        [ -n "$key" ] || continue
        keydate="${key#forma-}"; keydate="${keydate%%T*}"
        if [[ "$keydate" < "$cutoff" ]]; then
          docker run --rm \
            -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY \
            -e AWS_DEFAULT_REGION="${BACKUP_R2_REGION:-auto}" \
            amazon/aws-cli:latest \
            --endpoint-url "$BACKUP_R2_ENDPOINT" \
            s3 rm "s3://$BACKUP_R2_BUCKET/$REMOTE_PREFIX/$key" --only-show-errors
          printf '  removed %s\n' "$key"
        fi
      done <<< "$remote_keys"
  fi
else
  info "no bucket configured — keeping the dump locally only"
fi

info "pruning local dumps older than ${BACKUP_KEEP_DAYS:-14} days"
find "$BACKUP_DIR" -name 'forma-*.dump*' -mtime "+${BACKUP_KEEP_DAYS:-14}" -delete
ok "backup complete: $out"
