# FORMA private media worker
#
# Three stages: a builder that compiles the Node supervisor, a Python stage that
# installs the mesh parser from its pinned wheels, and a runtime image carrying
# only production dependencies and both compiled outputs. The runtime runs as a
# fixed non-root UID and expects a read-only root filesystem.
#
# The worker never receives the public asset bucket, the staging bucket, the
# upload signer, Medusa's secret keys, or the database URL. It gets exactly one
# credential: read-only access to the quarantine bucket (PLAN.md §8.7.3 A4).
#
# PHASE 4 ISOLATION (PLAN §9.7 item 2568): the Python parser in this image is
# run by the supervisor as a child process only in `direct` mode, the
# development shortcut. A child process is NOT the Phase 4 boundary — hostile
# meshes run under gVisor (`runsc`) through the host-level parser runner on the
# sandbox box, and the supervisor refuses to boot in production with
# PARSER_SANDBOX_MODE=direct for that reason. The runner and its pinned bundle
# live in `deploy/parser-runner/` and `parser/build-bundle.sh`.

FROM node:24.22-bookworm-slim AS builder
WORKDIR /repo
RUN corepack enable
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json ./
COPY tsconfig.base.json ./
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY apps/private-media-worker/package.json ./apps/private-media-worker/package.json
RUN pnpm install --frozen-lockfile --filter @forma/private-media-worker...
COPY tsconfig.base.json ./tsconfig.base.json
COPY apps/private-media-worker/src ./apps/private-media-worker/src
COPY apps/private-media-worker/tsconfig.json ./apps/private-media-worker/tsconfig.json
RUN pnpm --filter @forma/private-media-worker build
# `--legacy`: pnpm v10 refuses to deploy from a workspace without
# `inject-workspace-packages=true`, and turning that on for the whole repo would
# change every install. The flag keeps the exception in this image.
RUN pnpm --filter @forma/private-media-worker deploy --prod --legacy /out

# The parser: Python 3.12 with the versions the triangle caps were measured on
# (trimesh 5.2.2 / numpy), installed into a venv the runtime copies verbatim.
# No trimesh[easy], no format plugins, no shell utilities — see parser/pyproject.toml.
FROM python:3.12-slim AS parser
WORKDIR /parser
COPY apps/private-media-worker/parser/pyproject.toml apps/private-media-worker/parser/PROTOCOL.md ./
COPY apps/private-media-worker/parser/src ./src
RUN python -m venv /opt/parser \
 && /opt/parser/bin/pip install --no-cache-dir --upgrade pip \
 && /opt/parser/bin/pip install --no-cache-dir .

FROM python:3.12-slim AS runtime
# Node comes from its own image so the supervisor and the parser share one
# glibc; libstdc++ is what the node binary links against.
COPY --from=node:24.22-bookworm-slim /usr/local/bin/node /usr/local/bin/node
RUN apt-get update \
 && apt-get install -y --no-install-recommends libstdc++6 \
 && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    NODE_OPTIONS="--enable-source-maps" \
    WORKER_CONCURRENCY=2 \
    PYTHONDONTWRITEBYTECODE=1 \
    PARSER_PYTHON=/opt/parser/bin/python
WORKDIR /app
RUN groupadd -g 10001 worker \
 && useradd -u 10001 -g worker -M -s /usr/sbin/nologin worker \
 && mkdir -p /app && chown -R 10001:10001 /app
COPY --from=builder --chown=10001:10001 /out ./
COPY --from=parser --chown=10001:10001 /opt/parser /opt/parser
USER 10001:10001
# The decoder child and the parser both need a writable, private temp dir; mount
# tmpfs here with noexec,nosuid and a small size (768m for the image decoder,
# mirroring PLAN.md §8.7.3 E1; the parser works inside its own sandbox, 2568).
WORKDIR /app
ENTRYPOINT ["node", "dist/index.js"]
