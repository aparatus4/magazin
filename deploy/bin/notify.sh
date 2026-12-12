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

if [[ -n "${ALERT_WEBHOOK_URL:-}" ]]; then
  body="$(printf '{"text":"%s","source":"%s","host":"%s"}' "$(escape "$text")" "$(escape "$alert_name")" "$(escape "$host")")"
  if ! curl -fsS -m 10 -H 'content-type: application/json' --data "$body" "$ALERT_WEBHOOK_URL" >/dev/null; then
    printf 'notify: webhook did not accept the alert\n' >&2
    exit 1
  fi
  exit 0
fi

if [[ -n "${ALERT_EMAIL:-}" && -n "${RESEND_API_KEY:-}" && -n "${RESEND_FROM:-}" ]]; then
  body="$(printf '{"from":"%s","to":["%s"],"subject":"%s %s: %s","text":"%s"}' \
    "$(escape "$RESEND_FROM")" "$(escape "$ALERT_EMAIL")" "$(escape "$alert_name")" \
    "$(escape "$host")" "$(escape "${text:0:80}")" "$(escape "$text")")"
  if ! curl -fsS -m 15 \
    -H "authorization: Bearer $RESEND_API_KEY" \
    -H 'content-type: application/json' \
    --data "$body" https://api.resend.com/emails >/dev/null; then
    printf 'notify: the mail provider did not accept the alert\n' >&2
    exit 1
  fi
  exit 0
fi

printf 'notify: ALERT_EMAIL is set but RESEND_API_KEY/RESEND_FROM are not, so nothing was sent\n' >&2
exit 1
