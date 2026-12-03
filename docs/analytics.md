# Portrait funnel analytics

§9.6 item 2341, decision D-42: **Umami, self-hosted**, cookieless, on the app box.
This note is the operator's half: what the six events are, who emits each, and
what has to be created in Umami's own UI before a funnel can be read.

## The six events

Only these names exist. The allowlist lives in
`packages/contracts/src/analytics.ts` and is enforced in three places: the
browser tracker, the storefront's beacon route and Medusa's sender.

| event | emitted by | properties |
| --- | --- | --- |
| `portrait_start` | browser, after the brief is accepted | `subject_type`, `style_key`, `size_key`, `finish_key`, `plinth_key` |
| `portrait_photo_upload` | browser, after a batch finalizes | `photo_count` |
| `portrait_proof_view` | browser, when the commission page shows a proof | `proof_revision` |
| `portrait_proof_approved` | Medusa, on `proof_sent > approved` | `proof_revision` |
| `portrait_deposit` | Medusa, on the first deposit capture | `charge_id` |
| `portrait_balance_paid` | Medusa, on the first balance capture | `charge_id` |

Nothing else may ride an event: no gift note, filename, page URL, signed URL,
amount, commission id or customer id. A property outside the allowlist is a
`400` from the route, not a dropped field.

Why the split: the browser reports what only the browser saw; the three payment
and approval steps are recorded server-side because the customer may have closed
the tab. The deposit and balance are reported from the capture (the one claim the
CAS lets a caller win), so a webhook redelivery cannot double-count a payment.

## Consent

Umami sets no cookie and does not fingerprint, but the gate is an application
rule, not the vendor's: nothing is minted, stored or sent until the visitor turns
analytics on in the footer. Until then `forma_analytics_consent` is absent or
`denied`, there is no `forma_analytics_id`, and every tracker call returns
immediately.

Withdrawal is two steps, and both matter. The Server Action first calls
`POST /store/custom/commissions/analytics/withdraw`, which nulls
`commission.analytics_id` on the signed-in customer's rows in one transaction —
without it the deposit, approval and balance events would keep arriving for a
commission that was already started, while the footer said otherwise (D-44) —
and then the browser clears both cookies, which happens even if that call fails,
because a visitor's "off" must never depend on the network. Server-side events
for a commission created after the detach simply have no id and are dropped.

The anonymous id is 32 hex characters minted from `crypto.getRandomValues` at the
moment of consent. It rides the brief (`analytics_id`) so Medusa's server-side
events join the same visitor's funnel. It is never projected by a DTO, never
rendered in Admin, and never accepted as a query parameter.

## Transport

```
browser ──POST /api/analytics/events──▶ storefront (validate, allowlist)
                                          └─POST UMAMI_URL/api/send──▶ umami
Medusa  ──POST UMAMI_URL/api/send (server-side capture/approval events)
```

The browser never reaches the collector: no third-party origin, no CORS surface,
no page URL sent (the payload's `url` is always `/`, so a commission id in a path
cannot travel). The beacon route is same-origin-checked and rate-limited
(`analytics:event`, 120/min per address) and answers `204` when it forwards,
`202` when analytics is off or the collector is unreachable, `400` for a refused
body.

## Wiring it on the box

1. `deploy/.env`: `UMAMI_HOSTNAME` (the site's domain) and, once step 2 has run,
   `UMAMI_WEBSITE_ID`. The Caddy vhost is `ANALYTICS_HOST`; the compose file
   already passes `http://umami:3000` to both the storefront and Medusa as
   `UMAMI_URL`.
2. Bring the stack up, then create the website and the funnel with one command —
   it logs in, creates what is missing, and prints the id to paste into
   `deploy/.env`:

   ```sh
   UMAMI_URL=http://localhost:3000 \
   UMAMI_ADMIN_PASSWORD=<the admin password> \
   UMAMI_HOSTNAME=$UMAMI_HOSTNAME \
   pnpm --filter @forma/storefront umami:bootstrap
   # ... UMAMI_WEBSITE_ID=<uuid>
   ```

   Re-run it whenever the contract gains an event: it updates the "Portrait
   Studio" report in place, so the funnel follows `ANALYTICS_EVENTS` instead of
   drifting from it. The report is saved with a 7-day default range and a 30-day
   step window (the six steps really do span weeks); the window is minutes in
   Umami's API.
3. Restart the storefront and Medusa (`forma up`) so they pick the id up.

Until the id is set the routes stay silent by design: `verify:env` reports a
half-configured deployment, and `/api/analytics/events` answers `202` with
`x-analytics: off`.

## A local Umami, if the box is not up yet

This is what proved the plumbing here (2026-12-03): Umami **v2.20.2** from
source, against a second database on the dev Postgres (Neon) — `create database
umami`, then

```sh
git clone --depth 1 --branch v2.20.2 https://github.com/umami-software/umami.git
pnpm install --frozen-lockfile --dangerously-allow-all-builds   # pnpm 11 blocks postinstalls
DATABASE_TYPE=postgresql DATABASE_URL=.../umami pnpm build-db
DATABASE_TYPE=postgresql DATABASE_URL=.../umami pnpm update-db
DATABASE_TYPE=postgresql DATABASE_URL=.../umami APP_SECRET=<random> next dev -p 3005
```

The first boot seeds `admin` / `umami`; change it immediately on anything that
is not a throwaway. `pnpm dev` is enough — a production build is not needed to
create a website or read a funnel.

**One pitfall this found:** `/api/send` answers `200 {"beep":"boop"}` to a
request whose `User-Agent` its bot list matches, and drops the event silently —
`isbot` flags "FORMA storefront beacon" and "FORMA medusa". Both senders are
fixed: the storefront forwards the visitor's own agent (honest, and it keeps the
device class right), and Medusa sends a browser-shaped agent that names itself.
A funnel that silently stays empty is the failure this costs you an afternoon to
find.

## What is proven, and what is not

Proven here (2026-12-03): the contract's allowlist and dedupe rules; the consent
gate's cookie arithmetic and the "no grant ⇒ no id" rule; the control in a real
browser (grant mints a 32-hex id, withdraw clears both cookies); the beacon route
end to end against a stub collector — the forwarded body is exactly
`{type:"event",payload:{website,hostname,url:"/",name,id,data}}` with no extra
keys, and a gift note, a foreign origin, a bad id and an oversized body are each
refused with their own marker; Medusa's mapping and sender against a stubbed
`fetch`; the withdrawal route against Neon with minted customer JWTs (401
unauthenticated, `cleared: 2` for one owner, another owner's row untouched,
repeat `0`); and the module migration on the live database.

**Against a real Umami v2.20.2** (local stand-in, one website, one funnel): the
six events written through the two real transports — the browser path via
`/api/analytics/events` for start/upload/proof-view, and `sendFunnelEvent` from
Medusa for deposit/approval/balance — landed as six `website_event` rows with
`hostname=localhost:3000`, `url_path=/`, and the same session; the saved
"Portrait Studio" funnel then reported **1 visitor at every one of the six steps
(100%)** in the UI, and `pnpm --filter @forma/storefront umami:bootstrap`
created the website and report idempotently (a second run updated the report in
place and printed the same id).

Not yet: a browser run of the three client events from a real commission (it
needs a signed-in customer past the 24-hour Turnstile window; the beacon path
itself is proven above), and the box itself — Umami on the PidginHost VM with
the real hostname and its own database, which the same bootstrap command sets up.
