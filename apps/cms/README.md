# @forma/cms

Payload 3 CMS for FORMA, running on Neon Postgres. Pinned to Payload `3.94.2` and Next.js `16.4.6`.

## Local setup

1. Copy `.env.example` to `.env` and set a local Postgres `DATABASE_URL` and a
   random `PAYLOAD_SECRET`.
2. From the repository root:

   ```powershell
   pnpm install
   pnpm --filter @forma/cms dev
   ```

The CMS runs at `http://localhost:3001`; the admin is at `/admin`.

## Build and environment

`next build` runs with `NODE_ENV=production` but is not a deployment: it reads
`PAYLOAD_SECRET`, `DATABASE_URL` and `CMS_PUBLIC_URL` again when `next start`
loads the config, so a build must not be validated as a deployment. A build
therefore accepts what `CMS_ALLOW_INSECURE_ENV=1` accepts — a placeholder secret
and a loopback HTTP origin — and prints one warning per relaxed value. A
production server has no `NEXT_PHASE` and stays strict, so a misconfigured
deployment fails closed on its first Payload request: `/admin` and every
`/api/*` route answer 500 `CmsEnvValidationError` naming the variables. Note
that `/` still answers 200 — it is a static shell that never loads the Payload
config — so a healthcheck pointed at `/` calls a broken CMS healthy.

Structural mistakes still fail a build: a missing value, a malformed URL, and a
secret shorter than 32 characters. `CMS_ALLOW_INSECURE_ENV=1` remains the
explicit override for a non-deployment start, and it warns rather than passing a
value silently.

`pnpm --filter @forma/cms verify:env` is the deployment gate: the same strict
parse a production server performs, exiting 1 with the offending variables named.
Run it where the CMS is released, not in CI (a CI build has no deployment
configuration). It reads `.env` when one is present and the process environment
otherwise.

## Commands

```powershell
pnpm --filter @forma/cms dev
pnpm --filter @forma/cms build
pnpm --filter @forma/cms typecheck
pnpm --filter @forma/cms generate:types
pnpm --filter @forma/cms generate:importmap
```

## Content rules

- Romanian is the default locale; English is the fallback locale.
- The CMS owns editorial pages, projects, journal articles, materials, and
  legal copy. Commerce records (products, prices, inventory, orders, reviews)
  stay in Medusa.
- Never publish invented reviews, counts, scarcity, or delivery promises.
- Do not store customer photographs or private uploads in the CMS media
  collection; those belong in private R2 storage.

## Scope

This is a Phase 0 scaffold with Users and Media collections. The content model
is implemented in Phase 5. See `PLAN.md`.
