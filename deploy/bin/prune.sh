#!/usr/bin/env bash
# Bound the disk on either FORMA box.
#
#   deploy/bin/prune.sh [--keep-images N] [--cache-pressure PCT]
#                       [--stopped-after DURATION] [--oneoff-after DURATION]
#                       [--tmp-hours N] [--dry-run]
#
# Two boxes build images and keep state, and nothing used to prune the smaller
# one. This is the one policy both of them run: `forma deploy` calls it on the
# app box after a release, and the sandbox box runs it from its own timer
# (`deploy/parser-runner/install.sh`), because a box that has to be pruned by
# the other box stops being pruned the moment that box is down.
#
# Why these steps, and not `docker system prune -a --volumes`:
#   * a `forma/medusa:<sha>` from earlier today is *tagged*, so plain
#     `image prune` never removes it — releases accumulated until the app box
#     sat at 87 % on 2026-12-12. Keeping the newest N of each forma/* repository
#     is what changed that, and Docker refuses to remove an image a running
#     container uses, so the newest release can never be pruned away.
#   * build cache is not an image at all; it is what filled 31 GB. On this
#     engine the size caps are ignored (see step 3), so it is dropped when the
#     root filesystem passes --cache-pressure and kept below that.
#   * one-off test containers (`docker compose run …`, `docker run …`) survive
#     their exit unless something removes them; the app box had five of them.
#     Two more were still *running* after the session that made them ended,
#     which is worse than untidy: a running one-off carries its service's
#     labels, so `docker compose … exec -T <svc> …` answers from the one-off
#     (even while the service is stopped). Hence step 5 and its own, much
#     shorter window.
#   * a bundle install stages a full 236 MiB copy in /tmp, so those go too.
# Volumes are never touched: they hold the shop database and the ClamAV
# signatures, and `--volumes` on this command would delete both.
#
# Exit status is 0 unless Docker cannot be reached: a prune that fails must not
# fail a deploy, and every mutation below is already best-effort.
set -euo pipefail

KEEP_IMAGES=3
CACHE_PRESSURE_PCT=70
STOPPED_AFTER="168h"
# A one-off is a command, not a service: it finishes. One still running six
# hours later is residue from a session nobody closed, and while it lives it
# answers `compose exec` in place of its service. Separate from STOPPED_AFTER
# because the two risks are not alike — a stopped container is dead weight, a
# running one-off actively lies about the topology.
ONEOFF_AFTER="6h"
TMP_HOURS=24
DRY_RUN=0

info() { printf '\033[1;34m▸\033[0m %s\n' "$*"; }
ok()   { printf '\033[1;32m✓\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!\033[0m %s\n' "$*"; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --keep-images)   KEEP_IMAGES="${2:?--keep-images needs a number}"; shift 2 ;;
    --cache-pressure) CACHE_PRESSURE_PCT="${2:?--cache-pressure needs a percent}"; shift 2 ;;
    --stopped-after) STOPPED_AFTER="${2:?--stopped-after needs a duration}"; shift 2 ;;
    --oneoff-after)  ONEOFF_AFTER="${2:?--oneoff-after needs a duration}"; shift 2 ;;
    --tmp-hours)     TMP_HOURS="${2:?--tmp-hours needs a number}"; shift 2 ;;
    --dry-run)       DRY_RUN=1; shift ;;
    -h|--help)       awk 'NR>1 && /^#/ {sub(/^# ?/, ""); print; next} NR>1 {exit}' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) printf 'unknown argument: %s\n' "$1" >&2; exit 2 ;;
  esac
done

command -v docker >/dev/null || { printf 'docker is not installed\n' >&2; exit 1; }
docker info >/dev/null 2>&1 || { printf 'cannot talk to the Docker daemon\n' >&2; exit 1; }

run() { if (( DRY_RUN )); then printf '  would: %s\n' "$*"; else "$@"; fi }

# "168h" / "7d" / "90m" / "0" -> seconds. Anything else is rejected, and the
# caller falls back to the default rather than removing something by accident.
duration_seconds() {
  local d="$1"
  case "$d" in
    *d) [[ "${d%d}" =~ ^[0-9]+$ ]] && echo $(( ${d%d} * 86400 )) ;;
    *h) [[ "${d%h}" =~ ^[0-9]+$ ]] && echo $(( ${d%h} * 3600 )) ;;
    *m) [[ "${d%m}" =~ ^[0-9]+$ ]] && echo $(( ${d%m} * 60 )) ;;
    *s) [[ "${d%s}" =~ ^[0-9]+$ ]] && echo $(( ${d%s} )) ;;
    *)  [[ "$d" =~ ^[0-9]+$ ]] && echo "$d" ;;
  esac
}

running_before="$(docker ps -q | wc -l | tr -d ' ')"
printf '\033[1;34m▸\033[0m disk before: %s\n' "$(df -Ph / | awk 'NR==2 {print $3" used of "$2" ("$5")"}')"
docker system df

# 1. Untagged layers. `label!=keep` lets a build opt out; nothing sets it today,
#    but the deploy path has always carried the filter and a future image may.
info "dangling images"
run docker image prune -f --filter "label!=keep" >/dev/null || warn "dangling image prune failed"

# 2. Old tagged releases of our own images, newest KEEP_IMAGES per repository.
#    `docker images` lists newest first, so everything past the Nth line is an
#    earlier release of the same service. Docker silently refuses (`|| true`)
#    any ID a container still references — that refusal is the safety net.
info "release images (keeping the newest $KEEP_IMAGES per forma/* repository)"
repos="$(docker images --format '{{.Repository}}' | grep '^forma/' | sort -u || true)"
for repo in $repos; do
  removed=0
  while read -r id; do
    [[ -n "$id" ]] || continue
    if (( DRY_RUN )); then
      printf '  would: remove %s (%s)\n' "$repo" "$id"
    elif docker rmi -f "$id" >/dev/null 2>&1; then
      removed=$((removed + 1))
    else
      # Docker refuses an image a running container uses; say which and why
      # rather than reporting a prune that did not happen.
      warn "$repo $id: $(docker rmi -f "$id" 2>&1 | tail -1 | cut -c1-160)"
    fi
  done < <(docker images "$repo" --format '{{.ID}}' | awk -v keep="$KEEP_IMAGES" 'NR > keep')
  if (( removed )); then ok "$repo: removed $removed older release(s)"; fi
done

# 3. Build cache. Docker 29 on this box runs the containerd image store, where
#    the cache cap flags do nothing: `buildx prune --max-used-space 8GB` and
#    `--reserved-space 8GB` both answer "Total: 0B" while `buildx du` reports
#    16.52 GB reclaimable; an unconstrained `buildx prune -a` does reclaim it
#    (measured on the app box, 2026-12-13). So cap by pressure rather than by a
#    size the engine ignores: above CACHE_PRESSURE_PCT the cache goes entirely,
#    below it is kept for faster builds.
info "build cache (drop below ${CACHE_PRESSURE_PCT}% free-space pressure)"
disk_pct="$(df -P / | awk 'NR==2 {gsub("%","",$5); print $5}')"
if (( disk_pct < CACHE_PRESSURE_PCT )); then
  info "  root is ${disk_pct}% used, under ${CACHE_PRESSURE_PCT}% — cache kept"
elif (( DRY_RUN )); then
  printf '  would: docker buildx prune -f -a (root is %s%% used)\n' "$disk_pct"
else
  # `buildx prune` is the current spelling; `builder prune` is the alias older
  # CLIs answer to. Both are best-effort: a cache that will not prune must not
  # fail a deploy.
  docker buildx prune -f -a >/dev/null 2>&1 \
    || docker builder prune -f >/dev/null 2>&1 \
    || warn "build cache prune failed"
fi

# 4. Containers that are no longer running: one-off test runs, a `docker compose
#    run` that forgot --rm, the residue of a proof. The default window is a week,
#    long enough that no maintenance stop is ever caught by it; `--stopped-after
#    0` removes every stopped container, which is what an operator wants on a box
#    whose stopped containers are all test residue. The age is read from the
#    container's own `FinishedAt`, not from `docker container prune --until`,
#    which filters on creation time and would delete a long-lived container that
#    stopped a second ago.
info "containers stopped for more than $STOPPED_AFTER"
limit_s="$(duration_seconds "$STOPPED_AFTER")" || { warn "cannot parse --stopped-after '$STOPPED_AFTER'"; limit_s=604800; }
now="$(date +%s)"
for name in $(docker ps -a --filter status=exited --filter status=created --format '{{.Names}}' 2>/dev/null || true); do
  [[ -n "$name" ]] || continue
  finished="$(docker inspect -f '{{.State.FinishedAt}}' "$name" 2>/dev/null || true)"
  epoch="$(date -d "$finished" +%s 2>/dev/null || echo 0)"
  # A container that never ran reports the zero time; judge that one by its birth.
  if [[ "$epoch" =~ ^-?[0-9]+$ ]] && (( epoch <= 0 )); then
    epoch="$(date -d "$(docker inspect -f '{{.Created}}' "$name" 2>/dev/null)" +%s 2>/dev/null || echo 0)"
  fi
  # An undatable container is left alone: guessing here can destroy a service.
  [[ "$epoch" =~ ^[0-9]+$ ]] && (( epoch > 0 )) || { info "keeping $name (cannot read its stop time)"; continue; }
  age=$(( now - epoch ))
  if (( age < limit_s )); then
    info "keeping $name (stopped $(( age / 60 ))m ago)"
  elif (( DRY_RUN )); then
    printf '  would: remove %s (stopped %dh ago)\n' "$name" "$(( age / 3600 ))"
  elif docker rm "$name" >/dev/null 2>&1; then
    ok "removed $name (stopped $(( age / 3600 ))h ago)"
  else
    warn "could not remove $name"
  fi
done

# 5. One-off containers that are still *running*. Step 4 cannot see these: a
#    `docker compose run` the operator never closed, or a probe started by hand,
#    keeps running and keeps its `com.docker.compose.service` label — so
#    `docker compose … exec -T <svc> …` answers from the one-off, even while the
#    service is stopped, and a human's `forma shell <svc>` silently lands in a
#    test container. Two such probes sat on the app box for 21 h on 2026-12-13
#    and survived every prune. The window is ONEOFF_AFTER, not STOPPED_AFTER,
#    because a real one-off is a command that finishes in minutes. Only
#    containers carrying `com.docker.compose.oneoff=True` are touched — that is
#    compose's own marker for `run`, and no service container has it, so a
#    service is never removed here.
info "one-off containers still running after $ONEOFF_AFTER"
oneoff_limit_s="$(duration_seconds "$ONEOFF_AFTER")" || { warn "cannot parse --oneoff-after '$ONEOFF_AFTER'"; oneoff_limit_s=21600; }
removed_oneoffs=0
oneoff_seen=0
for name in $(docker ps --filter 'label=com.docker.compose.oneoff=True' --format '{{.Names}}' 2>/dev/null || true); do
  [[ -n "$name" ]] || continue
  # Re-read the label on this container instead of trusting the filter: this is
  # the one step that stops something that is running.
  oneoff="$(docker inspect -f '{{index .Config.Labels "com.docker.compose.oneoff"}}' "$name" 2>/dev/null || true)"
  [[ "$oneoff" == "True" ]] || { info "keeping $name (not a one-off)"; continue; }
  # A running container's FinishedAt is the zero time; its age is its birth.
  created="$(docker inspect -f '{{.Created}}' "$name" 2>/dev/null || true)"
  epoch="$(date -d "$created" +%s 2>/dev/null || echo 0)"
  [[ "$epoch" =~ ^[0-9]+$ ]] && (( epoch > 0 )) || { info "keeping $name (cannot read its creation time)"; continue; }
  age=$(( now - epoch ))
  if (( age < oneoff_limit_s )); then
    info "keeping $name (running for $(( age / 60 ))m)"
  elif (( DRY_RUN )); then
    printf '  would: stop and remove %s (one-off, running %dh)\n' "$name" "$(( age / 3600 ))"
    oneoff_seen=$(( oneoff_seen + 1 ))
  elif docker stop -t 10 "$name" >/dev/null 2>&1 && docker rm "$name" >/dev/null 2>&1; then
    ok "removed $name (one-off, running $(( age / 3600 ))h)"
    removed_oneoffs=$(( removed_oneoffs + 1 ))
    oneoff_seen=$(( oneoff_seen + 1 ))
  else
    warn "could not stop and remove $name (one-off, running $(( age / 3600 ))h)"
    oneoff_seen=$(( oneoff_seen + 1 ))
  fi
done
(( oneoff_seen )) || info "  no running one-off older than $ONEOFF_AFTER"

# 6. Staging directories a bundle install leaves in /tmp. Only paths owned by the
#    user running this, so a root-owned staging dir is never half-removed here.
info "staging directories in /tmp older than ${TMP_HOURS}h"
mapfile -t stale < <(find /tmp -maxdepth 1 \
  \( -name 'forma-release' -o -name 'forma-bundle.*' -o -name 'parser-src.*' \) \
  -user "$(id -u)" -mmin +"$(( TMP_HOURS * 60 ))" 2>/dev/null || true)
for path in "${stale[@]:-}"; do
  [[ -n "$path" ]] || continue
  if (( DRY_RUN )); then
    printf '  would: rm -rf %s (%s)\n' "$path" "$(du -sh "$path" 2>/dev/null | cut -f1)"
  elif rm -rf "$path" 2>/dev/null; then
    printf '  removed: %s\n' "$path"
  else
    warn "could not remove $path"
  fi
done

# A bundle install keeps exactly one previous rootfs for rollback. That is a
# fixed cost, not a leak — say its size so it is visible, never delete it.
if [[ -d /var/lib/forma-parser/bundle ]]; then
  info "parser bundle"
  du -sh /var/lib/forma-parser/bundle /var/lib/forma-parser/bundle.prev 2>/dev/null | sed 's/^/  /' || true
fi

running_after="$(docker ps -q | wc -l | tr -d ' ')"
# Retiring a one-off is the one sanctioned change to the running set, so account
# for exactly those; any other difference is news.
expected_running=$(( running_before - removed_oneoffs ))
if [[ "$running_before" != "$running_after" && "$expected_running" != "$running_after" ]]; then
  warn "running containers changed during the prune: $running_before before, $running_after after (expected $expected_running)"
elif (( removed_oneoffs )); then
  ok "$running_after running container(s), the $removed_oneoffs one-off(s) retired as intended"
else
  ok "all $running_after running container(s) are still up"
fi

printf '\033[1;34m▸\033[0m disk after: %s\n' "$(df -Ph / | awk 'NR==2 {print $3" used of "$2" ("$5")"}')"
docker system df
