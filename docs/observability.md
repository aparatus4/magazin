# Errors, liveness and alerts

§9.9. Three questions, three answers: what broke (Sentry), is the shop up (a
liveness URL), and did anyone hear about it (one webhook).

Everything here is **env-gated**. With no DSN and no webhook the repository
behaves exactly as it did before this layer existed: nothing is imported, nothing
is sent, and `verify:env` does not require either value. That is deliberate — the
wiring lands before the owner creates the accounts, and a half-configured
deployment is silent rather than crashy.

## What is wired

| Where | How it reports | Trigger |
| --- | --- | --- |
| Storefront server | `Sentry.captureRequestError` via `src/instrumentation.ts` | any error thrown while rendering a Server Component, running a Route Handler or Server Action |
| Storefront browser | `window.onerror` + `unhandledrejection` → `POST /api/errors` → server SDK | uncaught client errors, at most 10 per page |
| Medusa | Sentry node SDK, fed by the redacting `Logger` wrapper | every `error`/`panic` line, including Medusa's own 5xx error handler |
| The box | `deploy/bin/notify.sh` | a failing `forma doctor` (cron 08:00) or `forma backup` (03:15) |

**The browser does not talk to Sentry.** It posts a bounded report to this site's
own `/api/errors`; the route checks the origin, applies the rate budget, validates
exactly four fields, scrubs the text and forwards through the server SDK. Three
consequences: the ingest DSN never reaches a bundle, there is no third-party
script on the page, and there is no 143 kB gzip Sentry chunk against a 300 kB
initial-JS budget (measured: `@sentry/browser` alone is a 143 kB gzip chunk;
`@sentry/nextjs` is larger). Server-side capture still uses `@sentry/nextjs`.

## One redaction list

`packages/contracts/src/redact.ts` is the only implementation, shared by the
Medusa logger, both Sentry `beforeSend` hooks and the `/api/errors` route
(§8.7.3 J, D-38). It scrubs:

- whole presigned URLs and any `X-Amz-*` parameter,
- `Authorization` / `Cookie` headers and bare `Bearer`/`Basic` tokens,
- named secrets (`client_secret`, `upload_token`, `api_key`, …) in query strings
  and JSON fragments,
- provider key shapes (`sk_live_`, `whsec_`, `re_`, …),
- email addresses.

The event scrubber additionally drops the `user` scope, the request body and
cookie jar, and redacts any value under a credential-shaped key. Sentry v11
collects cookies, request bodies, query parameters and stack-frame local
variables **by default**, so `dataCollection` is explicitly closed; the scrubber
is the second line, not the only one.

What the rules cannot see — a customer filename interpolated into a message, a
gift note — stays a code-review rule (I9). Do not interpolate them.

**Privacy, stated plainly:** an error report carries no analytics consent id, no
cookie, no user and no request body; it is operational telemetry, not the funnel.
The consent gate governs Umami (`src/lib/analytics/consent.ts`), and nothing here
bypasses it — with analytics denied the site mints no anonymous id, so a report
has none to carry either.

## Environment

| Variable | App | Notes |
| --- | --- | --- |
| `SENTRY_DSN` | storefront, Medusa | One project is enough for both; the `service` tag separates them. Empty = off. Must be `https://<public-key>@<host>/<project-id>`; a project URL or a placeholder fails the deployment gate. |
| `SENTRY_ENVIRONMENT` | storefront, Medusa | Defaults to `NODE_ENV`. |
| `ALERT_WEBHOOK_URL` | `deploy/.env` | Any endpoint accepting `{"text": "..."}` (Slack incoming webhook, Mattermost, Zulip, a relay). Empty = failures stay in `deploy/backups/cron.log`. |

## Creating the project (owner step, one time)

1. Create a Sentry account and one project (the free plan is one project, which
   is enough: both apps share the DSN and are told apart by the `service` tag).
   The "Next.js" or "Browser JavaScript" platform both work; browser events
   arrive through the server, so no browser SDK or tunnel is needed.
2. Copy the DSN into `deploy/.env` as `SENTRY_DSN`, restart Medusa and the
   storefront (`forma up`). The storefront DSN is **not** build-time — no rebuild.
3. In Sentry, enable issue alerts by email (the free plan includes them). Per
   the owner's cost preference, do not add a paid plan or tracing.

Without a DSN the server logs nothing and `/api/errors` answers `202`, which is
the same shape the analytics beacon uses when Umami is off.

## Uptime

The monitor matrix. The first two are what an external service polls; the rest
are already covered inside the box.

| Probe | Proves | Visibility |
| --- | --- | --- |
| `https://$SITE_HOST/api/health` | DNS + TLS + Caddy + storefront process, with a fresh timestamp and `no-store` | public |
| `https://$SITE_HOST/ro` | the real render path (200 HTML) | public |
| `http://127.0.0.1:9000/health` | the API process | box-internal (`forma doctor`) |
| container healthchecks | Postgres, Valkey, Meilisearch, Umami, ClamAV | box-internal |

`/api/health` is **liveness, not readiness**: it does not touch Medusa, Redis or
Postgres. A dependency check there would page for a database blip while every
page still renders, and the dependency matrix already belongs to `forma doctor`
and to Medusa's own `/health`.

Recommended external monitor: a free tier (UptimeRobot free = 50 monitors at
5-minute intervals; BetterStack free = 10 at 3 minutes), checking the two public
URLs every 5 minutes and alerting to the same channel as `ALERT_WEBHOOK_URL`.
That account is owner-side and is **not** created in this repository.

## Alerts from the box

`forma doctor` runs at 08:00 from `forma cron install`. On any failure it now
posts one line naming the failed checks and exits `2`:

```
doctor: 2 problem(s) on forma-app: disk 91%, backup 40h old
```

A failed `forma backup` posts `backup FAILED on forma-app …`. `notify.sh` is a
no-op when `ALERT_WEBHOOK_URL` is empty, never fails a command, and escapes its
own text — the payload is `{"text": "...", "source": "forma", "host": "..."}`.

## What is proven here, and what is not

Proven (2026-12-03):

- the storefront and Medusa builds; `/api/health` answering `200` with
  `no-store` and a timestamp that changes per request;
- the env gate: with no DSN the SDK is not imported, and a placeholder or a
  project URL is refused by the storefront's `verify:env` and Medusa's production
  placeholder scan;
- one redaction list: a presigned URL, a Stripe key and an email address in an
  error message reach the collector as `[redacted]` / `[email]`;
- the browser path end to end against a local ingest sink: an uncaught error in a
  real browser became one envelope, with `service: storefront`, no `user`, no
  request body and the secrets scrubbed;
- `notify.sh` posting valid JSON to a local webhook, including quotes and a
  backslash, round-tripped exactly.

Not proven here, and named so nobody assumes otherwise:

- delivery to a real Sentry project — no DSN exists in this checkout;
- source maps: without an auth token nothing uploads them, so browser stacks in a
  production project will be minified;
- an alert reaching a human — no webhook is configured, and no external monitor
  account has been created;
- `medusa start` booting with the DSN in production (the hook is compiled into
  `.medusa/server/instrumentation.js`, but this checkout has no such deployment).
