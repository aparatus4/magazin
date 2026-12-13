#!/usr/bin/env bash
# Build the OCI rootfs the gVisor runner executes (PLAN §9.7 item 2568).
#
#   sudo ./build-bundle.sh [--source DIR] [--output DIR]
#
# Writes:
#   <output>/rootfs/            the exported filesystem
#   <output>/manifest.json      bundle digest, image id, parser version, deps
#
# The Docker daemon is used at build time only. At run time the runner reads
# <output>/rootfs directly and `runsc` gets no network and no image store.
set -euo pipefail

SOURCE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUTPUT="/var/lib/forma-parser/bundle"
TAG="forma/mesh-parser-bundle:local"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --source) SOURCE="$2"; shift 2 ;;
    --output) OUTPUT="$2"; shift 2 ;;
    -h|--help) sed -n '2,12p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

command -v docker >/dev/null || { echo "docker is required" >&2; exit 1; }
[[ -f "$SOURCE/Dockerfile.sandbox" ]] || { echo "no $SOURCE/Dockerfile.sandbox" >&2; exit 1; }

echo "▸ building $TAG from $SOURCE"
docker build --pull=false -f "$SOURCE/Dockerfile.sandbox" -t "$TAG" "$SOURCE"

IMAGE_ID="$(docker image inspect --format '{{.Id}}' "$TAG")"
BASE_REF="$(awk '/^FROM /{print $2; exit}' "$SOURCE/Dockerfile.sandbox")"
BASE_NAME="python:3.12-slim"
BASE_DIGEST="${BASE_REF#*@}"
PARSER_VERSION="$(docker run --rm "$TAG" /usr/local/bin/python3 -c 'import forma_mesh_parser as m; print(m.__version__)')"
PYTHON_VERSION="$(docker run --rm "$TAG" /usr/local/bin/python3 -c 'import platform; print(platform.python_version())')"
DEPS="$(docker run --rm "$TAG" /usr/local/bin/python3 -c 'import json, trimesh, numpy, lxml, networkx, defusedxml; print(json.dumps({"trimesh": trimesh.__version__, "numpy": numpy.__version__, "lxml": lxml.__version__, "networkx": networkx.__version__, "defusedxml": defusedxml.__version__}, sort_keys=True))')"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/forma-bundle.XXXXXX")"
cleanup() {
  rm -rf "$WORK"
  if [[ -n "${CONTAINER_ID:-}" ]]; then docker rm "$CONTAINER_ID" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT

CONTAINER_ID="$(docker create "$TAG")"
mkdir -p "$WORK/rootfs"
docker export "$CONTAINER_ID" | tar -xf - -C "$WORK/rootfs"

# A deterministic digest of the tree, independent of export order and mtimes.
BUNDLE_SHA="$(tar --sort=name --mtime='UTC 1970-01-01' --owner=0 --group=0 --numeric-owner \
  -cf - -C "$WORK/rootfs" . | sha256sum | awk '{print $1}')"

mkdir -p "$OUTPUT"
rm -rf "${OUTPUT:?}/rootfs"
mv "$WORK/rootfs" "$OUTPUT/rootfs"

cat > "$OUTPUT/manifest.json" <<JSON
{
  "schema_version": 1,
  "built_at": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "base_image": "$BASE_NAME",
  "base_image_digest": "$BASE_DIGEST",
  "image_id": "$IMAGE_ID",
  "bundle_sha256": "$BUNDLE_SHA",
  "parser_version": "$PARSER_VERSION",
  "python_version": "$PYTHON_VERSION",
  "dependencies": $DEPS
}
JSON

chmod 0644 "$OUTPUT/manifest.json"
chmod -R a+rX "$OUTPUT/rootfs"
echo "✓ bundle $BUNDLE_SHA at $OUTPUT"
echo "  parser $PARSER_VERSION, python $PYTHON_VERSION, image $IMAGE_ID"
