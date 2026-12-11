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

info "dumping $POSTGRES_DB"
"${COMPOSE[@]}" exec -T postgres pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
  --format=custom --compress=6 --no-owner > "$out" || die "pg_dump failed"

info "verifying the archive"
"${COMPOSE[@]}" exec -T postgres pg_restore --list < "$out" > /dev/null \
  || { rm -f "$out"; die "dump failed verification and was deleted"; }

sha="$(sha256sum "$out" | cut -d' ' -f1)"
bytes="$(stat -c %s "$out")"
printf '%s  %s\n' "$sha" "$(basename "$out")" > "$out.sha256"
ok "dumped $(( bytes / 1024 / 1024 )) MB, sha256 ${sha:0:12}…"

if (( upload )); then
  [[ -n "${BACKUP_R2_ENDPOINT:-}" ]] || die "--upload needs BACKUP_R2_ENDPOINT"
  info "uploading to s3://$BACKUP_R2_BUCKET/$BACKUP_R2_PREFIX/"
  docker run --rm \
    -e AWS_ACCESS_KEY_ID="${BACKUP_R2_ACCESS_KEY_ID:?set BACKUP_R2_ACCESS_KEY_ID}" \
    -e AWS_SECRET_ACCESS_KEY="${BACKUP_R2_SECRET_ACCESS_KEY:?set BACKUP_R2_SECRET_ACCESS_KEY}" \
    -e AWS_DEFAULT_REGION="${BACKUP_R2_REGION:-auto}" \
    -e AWS_REQUEST_CHECKSUM_CALCULATION=WHEN_REQUIRED \
    -e AWS_S3_ADDRESSING_STYLE=path \
    -v "$BACKUP_DIR:/backup:ro" \
    amazon/aws-cli:latest \
    --endpoint-url "$BACKUP_R2_ENDPOINT" \
    s3 cp "/backup/$(basename "$out")" "s3://$BACKUP_R2_BUCKET/$BACKUP_R2_PREFIX/$(basename "$out")" \
    --only-show-errors
  docker run --rm \
    -e AWS_ACCESS_KEY_ID="${BACKUP_R2_ACCESS_KEY_ID}" \
    -e AWS_SECRET_ACCESS_KEY="${BACKUP_R2_SECRET_ACCESS_KEY}" \
    -e AWS_DEFAULT_REGION="${BACKUP_R2_REGION:-auto}" \
    -e AWS_REQUEST_CHECKSUM_CALCULATION=WHEN_REQUIRED \
    -e AWS_S3_ADDRESSING_STYLE=path \
    -v "$BACKUP_DIR:/backup:ro" \
    amazon/aws-cli:latest \
    --endpoint-url "$BACKUP_R2_ENDPOINT" \
    s3 cp "/backup/$(basename "$out").sha256" "s3://$BACKUP_R2_BUCKET/$BACKUP_R2_PREFIX/$(basename "$out").sha256" \
    --only-show-errors
  ok "uploaded"

  if (( prune_remote )); then
    info "pruning remote dumps older than ${BACKUP_KEEP_DAYS:-14} days"
    cutoff="$(date -u -d "-${BACKUP_KEEP_DAYS:-14} days" +%Y%m%d)"
    docker run --rm \
      -e AWS_ACCESS_KEY_ID="${BACKUP_R2_ACCESS_KEY_ID}" \
      -e AWS_SECRET_ACCESS_KEY="${BACKUP_R2_SECRET_ACCESS_KEY}" \
      -e AWS_DEFAULT_REGION="${R2_PRIVATE_REGION:-auto}" \
      amazon/aws-cli:latest \
      --endpoint-url "$BACKUP_R2_ENDPOINT" \
      s3 ls "s3://$BACKUP_R2_BUCKET/$BACKUP_R2_PREFIX/" \
    | awk '{print $4}' | grep -E '^forma-[0-9]{8}T' \
    | while read -r key; do
        keydate="${key#forma-}"; keydate="${keydate%%T*}"
        if [[ "$keydate" < "$cutoff" ]]; then
          docker run --rm \
            -e AWS_ACCESS_KEY_ID="${BACKUP_R2_ACCESS_KEY_ID}" \
            -e AWS_SECRET_ACCESS_KEY="${BACKUP_R2_SECRET_ACCESS_KEY}" \
            -e AWS_DEFAULT_REGION="${R2_PRIVATE_REGION:-auto}" \
            amazon/aws-cli:latest \
            --endpoint-url "$BACKUP_R2_ENDPOINT" \
            s3 rm "s3://$BACKUP_R2_BUCKET/$BACKUP_R2_PREFIX/$key" --only-show-errors
          printf '  removed %s\n' "$key"
        fi
      done
  fi
else
  info "no bucket configured — keeping the dump locally only"
fi

info "pruning local dumps older than ${BACKUP_KEEP_DAYS:-14} days"
find "$BACKUP_DIR" -name 'forma-*.dump*' -mtime "+${BACKUP_KEEP_DAYS:-14}" -delete
ok "backup complete: $out"
