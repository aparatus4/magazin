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

[[ -n "${ALERT_WEBHOOK_URL:-}" ]] || exit 0

text="${1:-forma: an alert with no message}"
host="$(hostname -s 2>/dev/null || printf 'unknown')"

# JSON string escaping for one line: backslash, quote, control characters.
escape() {
  printf '%s' "$1" \
    | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' \
    | tr '\n\r\t' '   ' \
    | tr -d '\000-\010\013\014\016-\037'
}

body="$(printf '{"text":"%s","source":"forma","host":"%s"}' "$(escape "$text")" "$(escape "$host")")"

if ! curl -fsS -m 10 -H 'content-type: application/json' --data "$body" "$ALERT_WEBHOOK_URL" >/dev/null; then
  printf 'notify: webhook did not accept the alert\n' >&2
  exit 1
fi

exit 0
