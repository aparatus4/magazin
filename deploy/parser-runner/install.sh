#!/usr/bin/env bash
# Install or update the FORMA mesh parser runner on the sandbox box.
#
#   sudo ./install.sh /path/to/release [--port 8787]
#
# The release directory must contain:
#   runner/    runner.js, mesh-protocol.js, runsc.js  (the worker's built dist)
#   bundle/    rootfs/ and manifest.json              (parser/build-bundle.sh)
#
# Run this on `forma-sandbox` (10.0.0.3). It installs Node 24 from the official
# Docker image when the host has no suitable node, writes one mode-600 env file,
# installs the systemd unit, starts it, and proves the runner's own boot probe.
set -euo pipefail

RELEASE="${1:-}"
PORT="8787"
if [[ -z "$RELEASE" ]]; then
  echo "usage: $0 <release-dir> [--port N]" >&2
  exit 2
fi
shift
while [[ $# -gt 0 ]]; do
  case "$1" in
    --port) PORT="$2"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

[[ "$(id -u)" -eq 0 ]] || { echo "run with sudo" >&2; exit 1; }
[[ -f "$RELEASE/runner/runner.js" ]] || { echo "missing $RELEASE/runner/runner.js" >&2; exit 1; }
[[ -f "$RELEASE/bundle/manifest.json" ]] || { echo "missing $RELEASE/bundle/manifest.json" >&2; exit 1; }
[[ -d "$RELEASE/bundle/rootfs" ]] || { echo "missing $RELEASE/bundle/rootfs" >&2; exit 1; }

command -v docker >/dev/null || { echo "docker is required (build-bundle.sh uses it)" >&2; exit 1; }
command -v runsc >/dev/null || { echo "runsc is not installed" >&2; exit 1; }

# Node 24 is not in Ubuntu 24.04's archive. The image's binary is the same
# runtime the worker uses; copy it rather than adding a third-party apt repo.
if ! command -v node >/dev/null || [[ "$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -lt 24 ]]; then
  echo "▸ installing node 24 from node:24.22-bookworm-slim"
  docker pull node:24.22-bookworm-slim >/dev/null
  cid="$(docker create node:24.22-bookworm-slim)"
  docker cp "$cid:/usr/local/bin/node" /usr/local/bin/node
  docker rm "$cid" >/dev/null
  chmod 0755 /usr/local/bin/node
fi

install -d -m 0755 /opt/forma-parser/runner /etc/forma-parser
install -d -m 0711 /var/lib/forma-parser/jobs
install -d -m 0700 /var/lib/forma-parser/state

install -m 0644 "$RELEASE"/runner/*.js /opt/forma-parser/runner/
cat > /opt/forma-parser/runner/package.json <<'JSON'
{ "name": "forma-parser-runner", "private": true, "type": "module" }
JSON

# The bundle is replaced atomically enough for a single-file rootfs swap: the
# runner reads it per job, so a restart is the safe point.
rm -rf /var/lib/forma-parser/bundle.prev
if [[ -d /var/lib/forma-parser/bundle ]]; then
  mv /var/lib/forma-parser/bundle /var/lib/forma-parser/bundle.prev
fi
cp -a "$RELEASE/bundle" /var/lib/forma-parser/bundle
chmod 0755 /var/lib/forma-parser/bundle /var/lib/forma-parser/bundle/rootfs
chmod 0644 /var/lib/forma-parser/bundle/manifest.json

if [[ ! -f /etc/forma-parser/runner.env ]]; then
  secret="${PARSER_RUNNER_SECRET:-}"
  if [[ -z "$secret" ]]; then
    secret="$(openssl rand -hex 32)"
    echo "▸ generated a runner secret; read it with: sudo grep PARSER_RUNNER_SECRET /etc/forma-parser/runner.env"
  fi
  [[ ${#secret} -ge 32 ]] || { echo "PARSER_RUNNER_SECRET must be at least 32 characters" >&2; exit 1; }
  sed -e "s|^PARSER_RUNNER_PORT=.*|PARSER_RUNNER_PORT=$PORT|" \
      "$(dirname "${BASH_SOURCE[0]}")/runner.env.example" \
    | awk -v s="$secret" '/^PARSER_RUNNER_SECRET=/{print "PARSER_RUNNER_SECRET=" s; next} {print}' \
    > /etc/forma-parser/runner.env
  chmod 0600 /etc/forma-parser/runner.env
fi

install -m 0644 "$(dirname "${BASH_SOURCE[0]}")/forma-parser-runner.service" /etc/systemd/system/forma-parser-runner.service
systemctl daemon-reload
systemctl enable forma-parser-runner.service >/dev/null
systemctl restart forma-parser-runner.service

# ── Disk hygiene ─────────────────────────────────────────────────────────────
# This box builds a 236 MiB rootfs per release, keeps one rollback copy, and
# leaves a staging copy in /tmp; nothing here is a container the app box could
# notice, so it must bound itself. It runs the *same* script the app box runs
# after a deploy (deploy/bin/prune.sh) — copied, because this box has no repo
# checkout and no `forma`. A new prune.sh needs the same install, not a hand
# edit of /usr/local/sbin/forma-prune.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [[ -f "$SCRIPT_DIR/../bin/prune.sh" ]]; then
  install -m 0755 "$SCRIPT_DIR/../bin/prune.sh" /usr/local/sbin/forma-prune

  cat > /etc/systemd/system/forma-prune.service <<'UNIT'
[Unit]
Description=FORMA disk hygiene (images, build cache, stale test containers)

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/forma-prune --keep-images 3
Nice=10
IOSchedulingClass=idle
UNIT

  cat > /etc/systemd/system/forma-prune.timer <<'UNIT'
[Unit]
Description=Nightly FORMA disk hygiene on the sandbox box

[Timer]
OnCalendar=*-*-* 04:17:00
RandomizedDelaySec=10m
Persistent=true

[Install]
WantedBy=timers.target
UNIT

  systemctl daemon-reload
  systemctl enable --now forma-prune.timer >/dev/null

  # Before this timer existed the box carried a user crontab line doing the same
  # job. Retire it here so the two can never run a prune at the same time.
  if crontab -u phuser -l 2>/dev/null | grep -q 'forma-prune'; then
    crontab -u phuser -l 2>/dev/null | grep -v 'forma-prune' | crontab -u phuser -
    echo "▸ retired the bootstrap phuser cron line"
  fi

  echo "▸ pruning (same policy as the app box; the cache is dropped above 70 % use)"
  /usr/local/sbin/forma-prune --keep-images 3 --tmp-hours 1 || true
else
  echo "! deploy/bin/prune.sh is not next to install.sh; skipped the disk-hygiene timer" >&2
fi

echo "▸ waiting for the runner's boot probe"
# The runner binds the private address its env file names (never 0.0.0.0), so
# probe *that*: a 127.0.0.1 check fails on a runner that is up, which would make
# the one transcript that proves the boot probe green print a ✗ instead.
health_host="$(sed -n 's/^PARSER_RUNNER_BIND=//p' /etc/forma-parser/runner.env 2>/dev/null | tail -1)"
[[ -n "$health_host" && "$health_host" != "0.0.0.0" ]] || health_host="127.0.0.1"
health_url="http://${health_host}:${PORT}/v1/health"
for _ in $(seq 1 30); do
  if curl -fsS "$health_url" >/tmp/forma-runner-health.json 2>/dev/null; then
    cat /tmp/forma-runner-health.json
    echo
    echo "✓ runner is up ($health_url)"
    exit 0
  fi
  sleep 2
done

echo "✗ runner did not answer on $health_url; last journal lines:" >&2
journalctl -u forma-parser-runner.service -n 30 --no-pager >&2 || true
exit 1
