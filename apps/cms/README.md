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
production server has no `NEXT_PHASE` and stays strict: it refuses the same
environment, naming the variables, so a misconfigured deployment fails closed at
boot rather than at the first publish.

Structural mistakes still fail a build: a missing value, a malformed URL, and a
secret shorter than 32 characters. `CMS_ALLOW_INSECURE_ENV=1` remains the
explicit override for a non-deployment start.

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
