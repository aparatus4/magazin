#!/usr/bin/env bash
# Restore drill — read the backup back, instead of trusting that it lists.
#
# `forma backup` proves a dump is a valid archive; `forma doctor` proves the
# newest object is recent. Neither proves the object in the bucket can become a
# working database again. This does: it pulls the newest dump back *down from
# R2*, checks it against the checksum stored beside it, restores it into
# <database>_restore, and compares row counts with the live database.
#
# It never writes to the live database and drops the throwaway one at the end.
# Run it after any change to the backup path, and on a schedule you can keep —
# a restore you have never tried is a hope, not a backup.
#
#   forma restore-drill
#   deploy/bin/restore-drill.sh --local    # use the newest local dump instead

set -euo pipefail

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${FORMA_ENV_FILE:-$DEPLOY_DIR/.env}"

info() { printf '\033[1;34m▸\033[0m %s\n' "$*"; }
ok()   { printf '\033[1;32m✓\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31m✗\033[0m %s\n' "$*" >&2; exit 1; }

[[ -f "$ENV_FILE" ]] || die "no $ENV_FILE"
# shellcheck disable=SC1090
set -a; . "$ENV_FILE"; set +a

COMPOSE=(docker compose --project-name forma-app --env-file "$ENV_FILE" -f "$DEPLOY_DIR/docker-compose.yml")
LIVE="$POSTGRES_DB"
RESTORE="${POSTGRES_DB}_restore"
PREFIX="${BACKUP_R2_PREFIX:-postgres}"

use_local=0
case "${1:-}" in
  --local) use_local=1 ;;
  "") ;;
  *) die "usage: restore-drill.sh [--local]" ;;
esac

# The aws client reads AWS_*; the .env names the pair BACKUP_R2_*. Without this
# alias `docker run -e AWS_ACCESS_KEY_ID` copies an empty value and the pull
# fails with NoCredentialsError (the same gap that kept the bucket empty until
# 2026-12-12).
export AWS_ACCESS_KEY_ID="${BACKUP_R2_ACCESS_KEY_ID:-}"
export AWS_SECRET_ACCESS_KEY="${BACKUP_R2_SECRET_ACCESS_KEY:-}"

download="$remote_dump"
pulled=""

if (( use_local )); then
  info "using the newest local dump"
  pulled="$(ls -t "$DEPLOY_DIR"/backups/forma-*.dump | head -1)"
  [[ -n "$pulled" ]] || die "no local dump to restore"
  ok "$(basename "$pulled") ($(stat -c %s "$pulled") bytes)"
else
  [[ -n "${BACKUP_R2_ENDPOINT:-}" && -n "${BACKUP_R2_BUCKET:-}" ]] \
    || die "no BACKUP_R2_ENDPOINT/BUCKET in $ENV_FILE — use --local to drill the local copy"

  # Files pulled by the aws container must belong to the operator, or the
  # cleanup below cannot remove them (measured: root-owned leftovers in /tmp).
  workdir="$(mktemp -d "${TMPDIR:-/tmp}/forma-restore-drill.XXXXXX")"
  trap 'rm -rf "$workdir"' EXIT

  aws_cli() {
    docker run --rm \
      --user "$(id -u):$(id -g)" \
      -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY \
      -e AWS_DEFAULT_REGION="${BACKUP_R2_REGION:-auto}" \
      -e AWS_REQUEST_CHECKSUM_CALCULATION=WHEN_REQUIRED \
      -e AWS_S3_ADDRESSING_STYLE=path \
      -v "$workdir:/out" \
      amazon/aws-cli:latest --endpoint-url "$BACKUP_R2_ENDPOINT" "$@"
  }

  info "listing s3://$BACKUP_R2_BUCKET/$PREFIX/"
  listing="$(aws_cli s3 ls "s3://$BACKUP_R2_BUCKET/$PREFIX/")"
  remote_dump="$(printf '%s\n' "$listing" | awk '{print $4}' | grep -E '^forma-[0-9]{8}T.*\.dump$' | sort | tail -1)"
  [[ -n "$remote_dump" ]] || die "no dump object in s3://$BACKUP_R2_BUCKET/$PREFIX/"
  ok "newest object: $remote_dump"

  info "pulling it back down"
  aws_cli s3 cp "s3://$BACKUP_R2_BUCKET/$PREFIX/$remote_dump" "/out/$remote_dump" --only-show-errors
  aws_cli s3 cp "s3://$BACKUP_R2_BUCKET/$PREFIX/$remote_dump.sha256" "/out/$remote_dump.sha256" --only-show-errors
  pulled="$workdir/$remote_dump"
  ok "downloaded $(stat -c %s "$pulled") bytes"

  info "checking it against the checksum stored beside it"
  ( cd "$workdir" && sha256sum -c "$remote_dump.sha256" ) || die "the object in the bucket does not match its recorded checksum"
fi

info "creating $RESTORE"
"${COMPOSE[@]}" exec -T postgres psql -U "$POSTGRES_USER" -d postgres \
  -c "DROP DATABASE IF EXISTS $RESTORE" \
  -c "CREATE DATABASE $RESTORE OWNER $POSTGRES_USER" >/dev/null

info "restoring into $RESTORE"
if ! "${COMPOSE[@]}" exec -T postgres pg_restore -U "$POSTGRES_USER" -d "$RESTORE" --no-owner < "$pulled" 2>/tmp/forma-restore-drill.err; then
  warn "pg_restore reported problems (it exits non-zero for a database whose owner differs, which --no-owner mostly avoids):"
  head -10 /tmp/forma-restore-drill.err | sed 's/^/    /'
fi
rm -f /tmp/forma-restore-drill.err

counts() {
  "${COMPOSE[@]}" exec -T postgres psql -U "$POSTGRES_USER" -d "$1" -tA -F'|' -c "
    select 'product', count(*) from product
    union all select 'product_variant', count(*) from product_variant
    union all select 'customer', count(*) from customer
    union all select 'order', count(*) from \"order\"
    union all select 'commission', count(*) from commission
    union all select 'commission_asset', count(*) from commission_asset
    union all select 'quote', count(*) from quote
    order by 1;"
}

info "row counts: live vs restored"
counts "$LIVE"    > /tmp/forma-drill.live
counts "$RESTORE" > /tmp/forma-drill.restored
printf '    %-18s %10s %10s\n' table live restored
paste -d'|' /tmp/forma-drill.live /tmp/forma-drill.restored \
  | awk -F'|' '{printf "    %-18s %10s %10s %s\n", $1, $2, $4, ($2==$4 ? "" : "  (differs)")}'
rm -f /tmp/forma-drill.live /tmp/forma-drill.restored

# The tables that must match exactly, or the archive is not this shop. Writes
# that happened after the dump was taken legitimately make the volatile tables
# differ, so those are reported and not failed.
structural="$(printf '%s\n' product product_variant)"
for table in $structural; do
  live_rows="$("${COMPOSE[@]}" exec -T postgres psql -U "$POSTGRES_USER" -d "$LIVE" -tAc "select count(*) from $table")"
  restored_rows="$("${COMPOSE[@]}" exec -T postgres psql -U "$POSTGRES_USER" -d "$RESTORE" -tAc "select count(*) from $table")"
  (( live_rows == restored_rows )) || { "${COMPOSE[@]}" exec -T postgres psql -U "$POSTGRES_USER" -d postgres -c "DROP DATABASE $RESTORE" >/dev/null; die "$table has $live_rows rows live and $restored_rows restored — the archive is not this database"; }
done

info "spot checks in the restored copy"
"${COMPOSE[@]}" exec -T postgres psql -U "$POSTGRES_USER" -d "$RESTORE" -tA -F'|' -c "
  select 'newest product', coalesce(max(created_at)::text, '-') from product
  union all select 'newest order', coalesce(max(created_at)::text, '-') from \"order\"
  union all select 'active staff grants', count(*)::text from staff_role_assignment where revoked_at is null
  union all select 'commissions by status', coalesce(string_agg(status || '=' || n, ', ' order by status), '-')
    from (select status, count(*) n from commission group by status) s;" | sed 's/^/    /'

info "dropping $RESTORE"
"${COMPOSE[@]}" exec -T postgres psql -U "$POSTGRES_USER" -d postgres -c "DROP DATABASE $RESTORE" >/dev/null

ok "restore drill complete — the $( ((use_local)) && echo local || echo off-box) dump restores into a working database"
