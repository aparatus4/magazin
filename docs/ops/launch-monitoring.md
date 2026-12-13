# Launch monitoring — the numbered setup

> Everything below is a provider-panel task: do these in order, on the box only
> where noted. Nothing here is code that needs a review.

## Why this exists

`forma doctor` is a morning cron **on the same box it checks**. If the box is
down, dies, loses its address, runs out of disk at 02:00 or the TLS certificate
lapses, nothing runs — and the first signal is a customer saying the shop is
broken. Sentry is also off (`SENTRY_DSN` empty), so a server exception is
invisible too.

Two things fix that, and they are independent:

1. an **external** monitor that polls the public URLs from outside;
2. an **alert transport** so a cron failure on the box actually reaches a human.

Neither costs money at this shop's volume.

## Part 1 — the alert transport (15 minutes, on the box)

Do this first: it is what makes every later failure visible.

Pick **one** of two transports. Neither needs a Meta/WhatsApp/Messenger app:
those are customer-chat webhooks (inbound messages, verification handshakes, a
public callback URL) and are the hardest possible way to learn that a disk filled.

**Option A — email, using the mail provider the shop already has.** Nothing new
to sign up for; two lines instead of a webhook.

1. On the box, append to `deploy/.env` (**append, never rewrite** — it holds
   generated secrets):
   ```
   ALERT_EMAIL=you@example.com
   ```
   `RESEND_API_KEY` and `RESEND_FROM` are already there for transactional mail,
   and `notify.sh` reuses them.
2. Test: `./deploy/bin/notify.sh "forma alert test — ignore"` — a mail must
   arrive at that address.

**Option B — a JSON webhook.** `notify.sh` posts `{"text": …, "source": …,
"host": …}`, so the endpoint must accept that shape: **Slack** and Mattermost do.
**Discord** expects `{"content": …}` and **Telegram** expects form-encoded
`chat_id`/`text`, so both need a one-line relay; don't paste their raw URLs here
and expect text to arrive.

1. Create the incoming webhook in the channel and copy its URL.
2. Append to `deploy/.env`: `ALERT_WEBHOOK_URL=<the url>`.
3. Test with the same `notify.sh` line.

4. Confirm the doctor check now passes:
   ```
   ./deploy/bin/forma doctor
   ```
   The `alerting` line must read `✓ an alert webhook is configured`. (It is a
   failure, not a warning, when the variable is empty — a morning check that only
   writes to `cron.log` is the failure this command exists to catch.)
5. Prove the path end to end: deliberately break one thing doctor checks, e.g.
   ```
   ./deploy/bin/forma stop storefront
   ./deploy/bin/forma doctor || true      # posts the alert
   ./deploy/bin/forma start storefront
   ```
   One message, one line, naming the problem.

## Part 2 — the external uptime monitor (15 minutes, in a browser)

Whichever provider you pick, the two URLs and the assertion are the same.

1. Create a free account at https://uptimerobot.com (50 monitors, 5-minute
   interval) or https://betterstack.com (10 monitors, 3-minute interval).
2. Create **monitor 1**:
   - Type: **HTTP(s)**.
   - Friendly name: `FORMA storefront`.
   - URL: `https://www.3dprintstudio.ro/api/health`
   - Interval: 5 minutes (3 if BetterStack).
   - "Alert when": exists / does not exist → **must exist with keyword `ok`**
     (the route answers JSON; using a keyword assertion catches the case where a
     proxy serves a 200 error page).
   - Save.
3. Create **monitor 2**, same settings:
   - Friendly name: `FORMA API`.
   - URL: `https://api.3dprintstudio.ro/health`
   - Same keyword assertion.
4. Add the alert contact: your email (both providers verify it by email — click
   the link), plus the same chat channel if the provider supports it. Attach that
   contact to both monitors.
5. Leave the default re-notify (usually "every 30 minutes while down"); a shop
   that is down should keep saying so.

## Part 3 — proving it works (5 minutes, once)

1. In the provider panel, open monitor 1 → **Pause** is *not* the test. Instead,
   on the box:
   ```
   ./deploy/bin/forma stop storefront
   ```
2. Wait for the next check (≤ 5 minutes). A "down" notification must arrive —
   provider mail or chat, not `cron.log`.
3. Start it again:
   ```
   ./deploy/bin/forma start storefront
   ```
   The "up" notification must arrive on the following check.
4. Record the date of this drill in `PLAN.md` §13 (one line). A monitor nobody has
   seen fire is a monitor nobody knows works.

## Part 4 — error monitoring (optional, 10 minutes)

Only if you want stack traces, not just up/down:

1. Create a project at https://sentry.io (free tier is enough) — platform
   **Node.js** for the API and **Next.js** for the storefront.
2. Copy each project's DSN.
3. Add to `deploy/.env`:
   ```
   SENTRY_DSN=<the API project DSN>
   SENTRY_ENVIRONMENT=production
   ```
   and, for the storefront's own service block, the same pair (the compose file
   reads `SENTRY_DSN` for the storefront service already).
4. Restart, no rebuild needed:
   ```
   ./deploy/bin/forma restart medusa
   ./deploy/bin/forma restart storefront
   ```
5. Send one deliberate error from a browser console on the live site:
   `fetch('/api/errors', {method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({message:'forma sentry test'})})`
   — it must appear in the storefront project within a minute, and must **not**
   contain the string `forma sentry test` in any URL field if a customer email was
   involved (the redaction list runs on every event).

## What is still not covered after all of this

- A **silent data** failure: the shop serving 200 with an empty catalogue. That is
  why the crawl and the header gate exist (`pnpm qa:crawl`, `pnpm security:headers`)
  — run them after any deploy that touches the catalogue or the edge.
- A **provider-side** outage (Cloudflare, Neon, Stripe). The monitor tells you the
  site is down; the provider status pages tell you why.
