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

1. `deploy/.env`: `UMAMI_WEBSITE_ID` and `UMAMI_HOSTNAME` (the Caddy vhost is
   `ANALYTICS_HOST`; the compose file already passes `http://umami:3000` to both
   the storefront and Medusa as `UMAMI_URL`).
2. Sign in to `https://$ANALYTICS_HOST`, **Settings → Websites → Add website**:
   name `FORMA`, domain = `UMAMI_HOSTNAME`.
3. Copy the website id into `UMAMI_WEBSITE_ID`, then `forma up`.
4. Under **Reports → Funnels**, create "Portrait Studio" with the six steps in
   the order above; each step is the event name, not a URL. Save it as a shared
   report so the owner sees it without an account.

Until step 3 the routes stay silent by design: `verify:env` reports a
half-configured deployment, and `/api/analytics/events` answers `202` with
`x-analytics: off`.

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

Not yet: a browser run of the three client events (it needs a signed-in customer
whose account is past the 24-hour Turnstile window), and the funnel definition
itself, which only exists once the box runs and a website id is created.
