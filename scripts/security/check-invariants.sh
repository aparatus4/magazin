#!/usr/bin/env bash
#
# scripts/security/check-invariants.sh — the CI security gate (PLAN.md §8.7.4 V4,
# §8.7.5 "CI MUST fail on check-invariants.sh").
#
# One command surface over three source-shaped checks. None of them needs a
# database, a running Medusa, a browser or network access, which is what lets CI
# run them on every push:
#
#   check-invariants.mjs      the §8.7.2 invariants that are properties of the
#                             whole tree — which module may write a status, which
#                             module may mint a signed URL, what a private route
#                             must prove, no secret in public env, the storefront
#                             never reaching the admin surface, no disabled
#                             webhook tolerance, the pinned parser caps;
#   check-route-guards.mjs    every custom route file is behind the middleware
#                             its family requires (admin, store, internal);
#   check-migration-drift.mjs every custom module's DML model, committed
#                             snapshot, migration and supplemental security
#                             index still agree.
#
# Every check reads the source and prints one line per rule, so a red gate names
# the file and the invariant instead of a phase.
#
# Deliberately not `set -e`: each check must run even when an earlier one fails,
# and this file contains no `grep`-in-a-pipeline whose empty result could abort a
# run that already succeeded — the failure mode this repo has already paid for.
#
# Exit codes: 0 every invariant holds, 1 at least one check failed, 2 the gate
# could not start.
#
# Usage:
#   bash scripts/security/check-invariants.sh
#   FORMA_ROOT=/path/to/repo bash scripts/security/check-invariants.sh

set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="${FORMA_ROOT:-$(cd "$here/../.." && pwd)}"

if ! command -v node >/dev/null 2>&1; then
  printf 'FAIL node is required by this gate\n'
  exit 2
fi

if [ ! -d "$root/apps/medusa/src" ]; then
  printf 'FAIL %s does not look like the FORMA repo (no apps/medusa/src)\n' "$root"
  exit 2
fi

failed=0

run() {
  local name="$1"
  shift
  printf '\n== %s ==\n' "$name"
  if "$@"; then
    printf 'PASS %s\n' "$name"
  else
    local status=$?
    printf 'FAIL %s (exit %d)\n' "$name" "$status"
    failed=1
  fi
}

run "source invariants (I1, I2, I3, I6, I9, I12, webhook tolerance, parser caps)" \
  node "$here/check-invariants.mjs" --root "$root"
run "route guards (admin, store, internal)" \
  node "$here/check-route-guards.mjs" --root "$root"
run "migration drift (models, snapshots, migrations, required indexes)" \
  node "$here/check-migration-drift.mjs" --root "$root"

if [ "$failed" -ne 0 ]; then
  printf '\nFAIL security invariants: at least one check above failed.\n'
  exit 1
fi

printf '\nok   all security invariants hold\n'
