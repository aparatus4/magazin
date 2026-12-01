# FORMA private media worker
#
# Two stages: a builder that compiles the workspace package, and a runtime image
# that carries only production dependencies and the compiled output. The runtime
# runs as a fixed non-root UID and expects a read-only root filesystem.
#
# The worker never receives the public asset bucket, the staging bucket, the
# upload signer, Medusa's secret keys, or the database URL. It gets exactly one
# credential: read-only access to the quarantine bucket (PLAN.md §8.7.3 A4).

FROM node:24.22-alpine AS builder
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
RUN pnpm --filter @forma/private-media-worker deploy --prod /out

FROM node:24.22-alpine AS runtime
ENV NODE_ENV=production \
    NODE_OPTIONS="--enable-source-maps" \
    WORKER_CONCURRENCY=2
WORKDIR /app
RUN addgroup -g 10001 -S worker \
 && adduser -u 10001 -S worker -G worker \
 && mkdir -p /app && chown -R 10001:10001 /app
COPY --from=builder --chown=10001:10001 /out ./
USER 10001:10001
# The decoder child process needs a writable, private temp dir; mount tmpfs here
# with noexec,nosuid and a small size (768m mirroring PLAN.md §8.7.3 E1).
WORKDIR /app
ENTRYPOINT ["node", "dist/index.js"]
