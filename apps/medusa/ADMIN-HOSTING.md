# Hosting the Medusa Admin on Cloudflare Pages

The Admin is a static Vite SPA: `apps/medusa/.medusa/admin` (`index.html` plus
hashed assets). It has no server side; it calls the Medusa Admin API over HTTPS.
Pages is therefore enough — no worker, no SSR, no rewrite proxy.

This is an optional split. Medusa already serves the same bundle at
`https://<api-host>/app` when `ADMIN_DISABLED=false`, which is a supported
production mode. Host it separately only when you want the admin on its own
origin (strict CSP, Cloudflare Access, no staff surface on the API host).

## Prerequisites

- A Cloudflare account and a Pages project (e.g. `forma-admin`).
- The deployed Medusa API origin, e.g. `https://api.forma.example`.
- `CLOUDFLARE_API_TOKEN` (Pages: Edit) and `CLOUDFLARE_ACCOUNT_ID` for CI;
  `wrangler login` for one-off deploys.

## 1. Build with the API origin baked in

Medusa embeds the Admin's API origin at build time. A bundle built for
`localhost` cannot talk to the deployed API.

```bash
cd apps/medusa
ADMIN_BACKEND_URL=https://api.forma.example pnpm admin:build
```

## 2. Allow the Admin origin on the API

In `apps/medusa/.env` (or the deployment environment):

```dotenv
ADMIN_CORS=https://admin.forma.example,https://api.forma.example
AUTH_CORS=https://admin.forma.example,https://api.forma.example
STORE_CORS=https://forma.example,https://www.forma.example
ADMIN_BACKEND_URL=https://api.forma.example
ADMIN_PATH=/app
ADMIN_DISABLED=false   # keep the built-in /app until the Pages cutover works
```

Exact origins only — no wildcards, no trailing slash. Restart Medusa after the
change; CORS is read at boot.

## 3. Publish

```bash
cd apps/medusa
ADMIN_BACKEND_URL=https://api.forma.example \
  node scripts/deploy-admin.mjs --project forma-admin
```

The script writes two files into the build and then runs `wrangler pages deploy`:

- `_redirects` — `/* /index.html 200`, so client-side routes such as
  `/orders/order_123` load the SPA instead of a 404.
- `_headers` — `X-Frame-Options: DENY`, `nosniff`, a strict referrer policy,
  and a CSP whose `connect-src`/`img-src` are pinned to the Admin's own origin
  plus `ADMIN_BACKEND_URL`.

`--dry-run` (or running without `CLOUDFLARE_API_TOKEN`) prepares the files and
prints the command instead of publishing.

## 4. Verify before cutting over

1. Open `https://<project>.pages.dev`, sign in, and confirm the dashboard loads
   data (a CORS error here means the `ADMIN_CORS`/`AUTH_CORS` origin is wrong).
2. Navigate directly to a nested route and reload — it must return the SPA, not
   a 404 (`_redirects`).
3. Check the response headers on the Pages origin.
4. Run the deployed-header smoke test (`pnpm security:headers` with the
   production URLs) before release.

## 5. Disable the built-in `/app`

Only after the Pages origin works:

```dotenv
ADMIN_DISABLED=true
```

Rebuild/restart Medusa. `/app` then 404s, and staff use the Pages origin.

## Custom domain and access

Add `admin.forma.example` to the Pages project, then put Cloudflare Access (or
an equivalent SSO/allowlist) in front of it. The Medusa Admin login is still the
authorization boundary; Access is defense in depth so the login form is not
publicly reachable.

## Do not

- Do not host the Admin as a Next.js route in the storefront.
- Do not point `_redirects` at a proxy to the API; the SPA talks to the API
  directly and CORS is the control.
- Do not deploy a bundle built with a different `ADMIN_BACKEND_URL` than the
  environment it will call.
