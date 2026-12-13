#!/usr/bin/env bash
#
# WebKit's missing libraries, installed without root.
#
# Playwright's WebKit is an Ubuntu build. This Arch workstation provides none of
# the four soname families it links: ICU 74 (Arch ships 78), `libxml2.so.2`
# (Arch ships `.so.16`), and flite's `libflite*.so.1` (not packaged on Arch at
# all). `npx playwright install-deps` would ask for sudo and would not help:
# Arch has no `apt`.
#
# So the three Ubuntu packages are downloaded, extracted into a user-owned
# directory, and preloaded into the browser process by
# `scripts/e2e/lib/webkit-deps.mjs`. Nothing on the system is modified, no
# package manager is touched, and removing the whole thing is `rm -r` of the
# one directory.
#
#   bash scripts/e2e/install-webkit-deps.sh
#
# Idempotent: a second run downloads nothing it already has. `ar` and `tar` are
# the only tools required (both are in base Arch).
set -euo pipefail

ROOT="${FORMA_WEBKIT_DEPS_ROOT:-$HOME/.local/share/playwright-webkit-deps}"
DEBS="$ROOT/debs"
LIBS="$ROOT/root/usr/lib/x86_64-linux-gnu"
WORK="${FORMA_WEBKIT_DEPS_WORK:-$(mktemp -d)}"
POOL="${FORMA_UBUNTU_POOL:-http://archive.ubuntu.com/ubuntu/pool}"

mkdir -p "$DEBS" "$LIBS" "$WORK"

# The filenames move when Ubuntu publishes an update, so each package is a list
# of candidates; the first that answers 200 wins. A 404 on all of them means the
# pool moved and this list needs a new entry, which is why the miss is loud.
fetch_deb() {
  local name="$1"; shift
  if ls "$DEBS"/"$name"_*.deb >/dev/null 2>&1; then
    echo "have    $name"
    return 0
  fi
  local candidate
  for candidate in "$@"; do
    local file="${candidate##*/}"
    if curl -fsS -o "$DEBS/$file" --max-time 180 "$candidate"; then
      echo "fetched $file"
      return 0
    fi
  done
  echo "FAILED  $name — none of these exist in the pool:" >&2
  printf '          %s\n' "$@" >&2
  echo "          update the candidate list in $0" >&2
  return 1
}

fetch_deb libicu74 \
  "$POOL/main/i/icu/libicu74_74.2-1ubuntu3_amd64.deb" \
  "$POOL/main/i/icu/libicu74_74.2-1ubuntu3.1_amd64.deb"

fetch_deb libxml2 \
  "$POOL/main/libx/libxml2/libxml2_2.9.14+dfsg-1.3ubuntu3_amd64.deb" \
  "$POOL/main/libx/libxml2/libxml2_2.9.14+dfsg-1.3ubuntu3.1_amd64.deb"

fetch_deb libflite1 \
  "$POOL/universe/f/flite/libflite1_2.2-7_amd64.deb" \
  "$POOL/universe/f/flite/libflite1_2.2-6build1_amd64.deb"

for deb in "$DEBS"/*.deb; do
  scratch="$WORK/$(basename "$deb" .deb)"
  mkdir -p "$scratch"
  ( cd "$scratch" && ar x "$deb" && tar xf data.tar.* -C "$ROOT/root" )
done

echo
echo "extracted into $LIBS"
for soname in libicudata.so.74 libicuuc.so.74 libicui18n.so.74 libxml2.so.2 \
  libflite.so.1 libflite_cmu_us_kal16.so.1; do
  if [ -e "$LIBS/$soname" ]; then
    echo "  ok      $soname"
  else
    echo "  MISSING $soname" >&2
    exit 1
  fi
done

echo
echo "Now run a suite in Safari's engine:"
echo "  E2E_BROWSER=webkit pnpm test:e2e -- --no-visual"
echo
echo "Uninstall: rm -r $ROOT"
