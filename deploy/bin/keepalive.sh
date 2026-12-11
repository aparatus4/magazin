#!/usr/bin/env bash
# One real database request a day, so Supabase's Free plan does not pause the
# backup project after a week of inactivity.
#
# Why this exists: the Free plan pauses a project that shows "low activity" over
# a 7-day window, and the metric is *user database activity* — a few requests to
# the database each day over the previous week is Supabase's own guidance. The
# nightly backup and the morning doctor both talk to the **Storage** gateway,
# which the policy does not promise to count, so this makes the question moot
# with a single PostgREST read.
#
# Keys: the legacy `anon` JWT is being retired, so this uses whatever is in
# SUPABASE_API_KEY and sends it in `apikey` — the new `sb_publishable_…` and
# `sb_secret_…` keys travel in the same header (a publishable key is enough: a
# 200 with `[]` is still a query against the database, which is the whole point).
#
# Run daily by `forma cron install`; a failure exits non-zero so the cron log and
# `notify.sh` see it.

set -euo pipefail

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${FORMA_ENV_FILE:-$DEPLOY_DIR/.env}"

[[ -f "$ENV_FILE" ]] || { echo "no $ENV_FILE" >&2; exit 1; }
# shellcheck disable=SC1090
set -a; . "$ENV_FILE"; set +a

# Not configured is not a failure: a box without a Supabase backup target should
# not have a red cron line every morning.
if [[ -z "${SUPABASE_URL:-}" || -z "${SUPABASE_API_KEY:-}" ]]; then
  echo "keepalive skipped: SUPABASE_URL / SUPABASE_API_KEY not set"
  exit 0
fi

base="${SUPABASE_URL%/}"
table="${SUPABASE_KEEPALIVE_TABLE:-}"
if [[ -n "$table" ]]; then
  url="$base/rest/v1/$table?select=*&limit=1"
else
  # No table configured: the PostgREST root still resolves the request against
  # the project, but prefer a real row read (see SUPABASE_KEEPALIVE_TABLE).
  url="$base/rest/v1/"
fi

out="$(mktemp)"
trap 'rm -f "$out"' EXIT

code="$(curl -sS -o "$out" -w '%{http_code}' -m 20 \
  -H "apikey: ${SUPABASE_API_KEY}" \
  -H "Authorization: Bearer ${SUPABASE_API_KEY}" \
  "$url" 2>/dev/null || true)"

case "$code" in
  200|204|206)
    echo "keepalive ok: HTTP $code from ${table:-the project root} ($(wc -c < "$out") bytes)"
    ;;
  *)
    echo "keepalive FAILED: HTTP ${code:-none} — $(head -c 200 "$out" | tr -d '\n')" >&2
    if [[ -x "$DEPLOY_DIR/bin/notify.sh" ]]; then
      "$DEPLOY_DIR/bin/notify.sh" "supabase keepalive failed (HTTP ${code:-none}) on $(hostname -s 2>/dev/null || echo box)" || true
    fi
    exit 1
    ;;
esac
