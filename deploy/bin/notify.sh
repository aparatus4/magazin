#!/usr/bin/env bash
# notify — one alert out, to whatever accepts a JSON webhook.
#
#   deploy/bin/notify.sh "doctor: disk 91% used on forma-app"
#
# Why a webhook and not a provider: the owner has not chosen an alert channel
# yet, and every option that matters (Slack incoming webhook, Mattermost, Zulip,
# a healthchecks.io ping, a small relay) accepts `{"text": "..."}` at one URL.
# So the box carries the shape, and the destination is one line in deploy/.env.
#
# Exit codes: 0 sent, or nothing configured (a no-op, never a failure); 1 the
# webhook refused or could not be reached. Callers treat 1 as advisory — an
# alert that cannot be delivered must not turn a working box into a failed one.
#
# The text is our own (check names, percentages, container status); it is escaped
# before it becomes JSON and never includes a secret.

set -euo pipefail

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${FORMA_ENV_FILE:-$DEPLOY_DIR/.env}"

[[ -f "$ENV_FILE" ]] || exit 0
# shellcheck disable=SC1090
set -a; . "$ENV_FILE"; set +a

text="${1:-an alert with no message}"
host="$(hostname -s 2>/dev/null || printf 'unknown')"
# What the human sees. `forma` is the project's internal name (the repo, the
# compose project, this CLI); the shop is 3D Print Studio, and an alert that
# arrives from an unrecognised product gets filtered as junk. Overridable for a
# second deployment on the same mail provider.
alert_name="${ALERT_NAME:-3D Print Studio}"

# JSON string escaping for one line: backslash, quote, control characters.
escape() {
  printf '%s' "$1" \
    | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' \
    | tr '\n\r\t' '   ' \
    | tr -d '\000-\010\013\014\016-\037'
}

# Two transports, because "a webhook URL" is one account you may not have. The
# shop's own mail provider is already configured on this box, so an alert can
# reach a human without a chat workspace, a bot, or a new signup.
if [[ -z "${ALERT_WEBHOOK_URL:-}" && -z "${ALERT_EMAIL:-}" ]]; then
  exit 0
fi

# One fault, one mail. On 2026-12-13 two identical `disk 87%` mails arrived 9.9 s
# apart, two identical `storefront health` mails 75 s apart, and fifty identical
# calls became fifty deliveries in 1.39 s (alert-drill flood): the doctor runs
# from cron *and* from a human's shell, so the same fault repeats. The key is the
# message with the digits stripped — `disk 87%` and `disk 91%` are one fault, not
# two — and the last successful send is remembered for ALERT_COOLDOWN_SECONDS
# (default 6 h). The first send always goes; a suppressed one says so on stderr
# and exits 0, so the caller's own exit code is never changed (the doctor still
# exits 2, and a human running it still sees the problem). Nothing is recorded
# when delivery fails, so an outage retries instead of silencing the next six
# hours.
STATE_DIR="${FORMA_ALERT_STATE_DIR:-$DEPLOY_DIR/.alert-state}"
cooldown="${ALERT_COOLDOWN_SECONDS:-21600}"
key="$(printf '%s' "$text" | tr -d '0-9' | tr -cs '[:alnum:]' '_' | cut -c1-120)"
stamp="$STATE_DIR/${key:-alert}"
now="$(date +%s)"
if [[ -f "$stamp" ]]; then
  last="$(cat "$stamp" 2>/dev/null || printf '0')"
  if [[ "$last" =~ ^[0-9]+$ ]] && (( now - last < cooldown )); then
    printf 'notify: suppressed (this fault was sent %ss ago, cooldown %ss): %s\n' \
      "$(( now - last ))" "$cooldown" "$text" >&2
    exit 0
  fi
fi
# Only after the provider accepted it: a failed send must not burn the window.
sent() {
  mkdir -p "$STATE_DIR" 2>/dev/null || return 0
  printf '%s\n' "$now" >"$stamp" 2>/dev/null || true
}

# Both sinks, deliberately. A webhook reaching Discord and an email reaching the
# owner's phone answer different questions ("did the team see it" vs "did I"), and
# the old either/or meant adding the webhook silently stopped the email. `sent`
# is idempotent: the cooldown stamp is written once either way, and a transport
# that fails is reported without preventing the other from trying.
delivered=0

if [[ -n "${ALERT_WEBHOOK_URL:-}" ]]; then
  body="$(printf '{"text":"%s","source":"%s","host":"%s"}' "$(escape "$text")" "$(escape "$alert_name")" "$(escape "$host")")"
  if curl -fsS -m 10 -H 'content-type: application/json' --data "$body" "$ALERT_WEBHOOK_URL" >/dev/null; then
    delivered=1
  else
    printf 'notify: webhook did not accept the alert\n' >&2
  fi
fi

if [[ -n "${ALERT_EMAIL:-}" && -n "${RESEND_API_KEY:-}" && -n "${RESEND_FROM:-}" ]]; then
  body="$(printf '{"from":"%s","to":["%s"],"subject":"%s %s: %s","text":"%s"}' \
    "$(escape "$RESEND_FROM")" "$(escape "$ALERT_EMAIL")" "$(escape "$alert_name")" \
    "$(escape "$host")" "$(escape "${text:0:80}")" "$(escape "$text")")"
  if curl -fsS -m 15 \
    -H "authorization: Bearer $RESEND_API_KEY" \
    -H 'content-type: application/json' \
    --data "$body" https://api.resend.com/emails >/dev/null; then
    delivered=1
  else
    printf 'notify: the mail provider did not accept the alert\n' >&2
  fi
fi

if (( delivered )); then
  sent
  exit 0
fi

printf 'notify: no transport accepted the alert (webhook and email both unset or failing)\n' >&2
exit 1
