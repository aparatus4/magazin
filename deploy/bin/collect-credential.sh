#!/usr/bin/env bash
# Write secret settings into a mode-600 staging file without ever echoing a
# value — and without needing an interactive terminal.
#
#   collect-credential.sh /tmp/stage.env SUPABASE_URL=https://x.supabase.co \
#       SUPABASE_API_KEY=sb_publishable_xxx
#
#   printf '%s\n' "$secret" | collect-credential.sh /tmp/stage.env SUPABASE_API_KEY
#
# Why both forms: an operator terminal reached over a phone or a chat client may
# hand a script NO stdin. A `set -eu` script whose only input is `read -rs` then
# prints its prompt, gets EOF, exits 1 and writes nothing — which the user
# reports as "your script didn't work". So values come from argv first, and only
# a bare KEY is read from stdin, with a clear usage error when that is empty too.
#
# A PUBLISHABLE key (sb_publishable_…) is public by design — it ships inside
# browser bundles — so passing it in argv is fine. A SECRET key (sb_secret_…,
# sk_…, a password) belongs on the pipe form so it stays out of argv and history.
#
# The file is written under umask 077 + chmod 600, and only `name len=N` is
# printed. Merge it into the real .env with awk afterwards (never rewrite the
# box's .env wholesale — it holds generated secrets the workstation's does not)
# and shred it when done.

set -u

if [ $# -lt 2 ]; then
  cat >&2 <<'USAGE'
usage: collect-credential.sh <staging-file> KEY[=value] [KEY2[=value] ...]
  KEY=value  written as-is
  KEY        value read from stdin, one line per bare KEY
USAGE
  exit 2
fi

out=$1; shift
umask 077
: > "$out" || { echo "cannot write $out" >&2; exit 1; }
chmod 600 "$out"

for spec in "$@"; do
  name=${spec%%=*}
  case "$name" in
    ''|*[!A-Za-z0-9_]*) echo "bad variable name: '$name'" >&2; rm -f "$out"; exit 2 ;;
  esac
  if [ "$name" = "$spec" ]; then
    value=''
    IFS= read -r value || true
    if [ -z "$value" ]; then
      echo "no value for $name: pass $name=… or pipe the value on stdin" >&2
      rm -f "$out"; exit 2
    fi
  else
    value=${spec#*=}
  fi
  len=$(printf '%s' "$value" | wc -c)
  printf '%s=%s\n' "$name" "$value" >> "$out"
  unset value
  printf '  %s len=%s\n' "$name" "$len"
done

echo "staged in $out (mode 600) — merge with awk, then shred -u $out"
