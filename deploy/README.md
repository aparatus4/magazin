# Running FORMA

Two machines, one command surface. This directory is the whole operations story:
`forma` wraps Docker Compose, backups, health checks and deploys so that keeping
the shop alive never depends on remembering a compose invocation.

| Box | Spec | Runs |
| --- | --- | --- |
| **app** (CloudV 2, 4 vCPU / 8 GB, €8/mo) | public 80/443 only | Caddy, storefront, Medusa, Postgres, Valkey, Valkey (queue), Meilisearch, Umami, **ClamAV and the private media worker** (images), and Payload when Phase 5 lands |
| **sandbox** (CloudV 1, 2 vCPU / 4 GB, €4/mo) | **no public port** | the mesh parser from Phase 4 (`runsc`), and nothing else yet |

Why two: the sandbox is the only box that will run hostile *mesh* files under
gVisor. Images do not need that boundary — the worker decodes them in a scrubbed
child with its own limits — so the scanner and the image worker live on the app
box; without them no upload could ever become an `available` asset, and the
sandbox box is not provisioned yet. It holds no database, no Stripe key and no
customer data either way. Moving `clamd` + `media-worker` to the sandbox is the
correction once that box exists (see the cap-sum note in `docker-compose.yml`).

Both boxes live in the PidginHost panel's **private network**. Firewall rules
that are not optional:

| Box | Rule |
| --- | --- |
| app | allow 80, 443 from anywhere; 22 from your IP only; 9000 and 3310 stay inside the compose network (never published) |
| sandbox | allow 22 from your IP only; **nothing else inbound** |

ClamAV's protocol has no authentication, which is why 3310 is never published and
never leaves a container network.

---

## 1. First install (once per box)

Run as a user with sudo. On a fresh Ubuntu/Debian VM:

```bash
# 1. Your account, and no root logins
#
# PidginHost images refuse root over SSH and hand out `phuser` with passwordless
# sudo; on those boxes skip this and keep `phuser`. On an image that only gives
# root, create a service account first:
#
#   sudo adduser --disabled-password --gecos "" forma
#   sudo usermod -aG sudo,docker forma
#
# Everything below assumes a non-root user with sudo, whatever its name.

# 2. Docker Engine + Compose plugin (official convenience script)
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker forma

# 3. Security updates, unattended
sudo apt update && sudo apt install -y unattended-upgrades
sudo dpkg-reconfigure --priority=low unattended-upgrades   # answer: yes

# 4. A swapfile — 2 GB on the app box, 1 GB on the sandbox.
#    Purpose: turn an OOM kill into a slow minute. Not a substitute for RAM.
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab

# 5. Timezone + automatic restarts of Docker containers after reboot
sudo timedatectl set-timezone Europe/Bucharest   # backup cron is local time
sudo systemctl enable docker
```

Log out and back in so the `docker` group applies.

## 2. Put the code and the secrets in place

```bash
git clone git@github.com:<you>/magazin.git ~/forma && cd ~/forma
cp deploy/.env.example deploy/.env
$EDITOR deploy/.env      # every value; the file lists where to get each one
chmod 600 deploy/.env
chmod +x deploy/bin/forma deploy/bin/backup.sh
```

`deploy/.env` is the only secret store on the box. It is not in git, it is mode
600, and the compose files pass values to containers explicitly rather than
leaking the whole file into every service.

## 3. First boot

```bash
./deploy/bin/forma config          # validates both compose files, starts nothing
./deploy/bin/forma up              # starts the app box, waits for health
./deploy/bin/forma logs medusa     # if anything is unhappy
```

Then, once:

```bash
# Apply the schema (also runs on every deploy)
export RELEASE=$(git rev-parse --short HEAD)
docker compose --project-name forma-app --env-file deploy/.env -f deploy/docker-compose.yml \
  --profile tools run --rm medusa-migrate

# Seed the catalogue, then prove it
docker compose --project-name forma-app --env-file deploy/.env -f deploy/docker-compose.yml \
  exec medusa pnpm --filter @forma/medusa exec medusa exec ./src/scripts/seed.ts
./deploy/bin/forma logs medusa | grep -i seed
```

**Then put the *seeded* publishable key into `deploy/.env`, not the first one you
find.** Medusa creates a `Default Publishable API Key` scoped to an empty
`Default Sales Channel` before the seed ever runs, so `select token … limit 1`
hands you a key that can see zero products — the storefront then builds cleanly
and renders honest empty states, which reads like a catalogue bug. Take the key
scoped to the storefront channel, and check the count it can see:

```bash
docker compose --project-name forma-app --env-file deploy/.env -f deploy/docker-compose.yml \
  exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tA <<'SQL'
select ak.token
from api_key ak
join publishable_api_key_sales_channel p on p.publishable_key_id = ak.id
join sales_channel sc on sc.id = p.sales_channel_id
where ak.type = 'publishable' and sc.name = 'FORMA Storefront';
SQL
```

Write it into **both** `MEDUSA_PUBLISHABLE_KEY` and
`NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY` (the second one is inlined by `next build`,
so it needs a rebuild — `forma deploy` does that), then confirm the API agrees:

```bash
curl -s -H "x-publishable-api-key: $(grep '^MEDUSA_PUBLISHABLE_KEY=' deploy/.env | cut -d= -f2-)" \
  http://127.0.0.1:9000/store/products?limit=1 | python3 -c 'import json,sys; print(json.load(sys.stdin)["count"])'
```

Then create the first Admin user and grant the first role. Both are deliberately
operator-only — Medusa's admin shows a plain sign-in form with no self-registration,
and every Admin route needs a role the API cannot grant itself — so they live behind
one interactive command:

```bash
./deploy/bin/forma admin                      # prompts: email, then the password twice
./deploy/bin/forma admin you@studio.example ops   # same, with email and role given
```

Roles are `ops`, `artist`, `finance` and `admin` (§8.7.3 G12). The password is read
without echo, handed to the container through its environment rather than its argv,
and never written to `deploy/.env`, the shell history or the logs. Prefer a password
manager and at least 16 characters; nothing rotates it for you.

Bring up the sandbox box on its own host:

```bash
./deploy/bin/forma sandbox up
./deploy/bin/forma sandbox logs media-worker
```

## 4. Every day

```bash
forma status     # what is running, memory per container
forma doctor     # disk, memory, containers, backups, cert, ClamAV signatures
forma logs       # follow everything; `forma logs medusa` for one service
```

`forma cron install` puts two jobs in your crontab: a backup at 03:15 and
`doctor` at 08:00. Both append to `deploy/backups/cron.log`. `doctor` now probes
the same two URLs an external monitor polls (`https://$SITE_HOST/api/health` and
Medusa's `/health`) and exits `2` on any failed check.

**So that an exit code is not the whole alert:** set `ALERT_WEBHOOK_URL` in
`deploy/.env` and a failing `doctor` or `backup` posts one line to it. Errors go
to Sentry when `SENTRY_DSN` is set (storefront and Medusa share one project).
Both are optional and both are silent when unset — `docs/observability.md` has
the probe matrix, the account setup and exactly what is proven.

## 5. Deploying a change

```bash
forma deploy
```

It pulls, builds the two images at the new commit, runs `medusa db:migrate` as a
one-shot, restarts, waits for health and prunes old images. If a service never
becomes healthy it prints the container list and stops — the previous images are
still on disk, so `git checkout <old-sha> && forma deploy` is a rollback.

The order inside that command is not cosmetic: **the storefront image cannot be
built without a live Medusa.** Its catalogue pages prerender by reading the API,
so `next build` fails with `MissingMedusaConfigError` if nothing answers. That is
why `forma deploy` starts the data services, migrates, brings Medusa up healthy,
and only then builds the storefront with `--network=host` against
`127.0.0.1:9000` — which is also why Medusa publishes loopback-only. Expect the
API to be briefly unavailable mid-deploy and the storefront to keep serving the
old build until the switch.

Two things that are **not** a restart:

- `NEXT_PUBLIC_*` values are build arguments **and** runtime environment: the
  storefront's env schema reads them at runtime through a computed `process.env`
  lookup, which `next build` never inlines (D-89), so a value that exists only as
  a build arg is null inside the container. Both come from the same `deploy/.env`
  line — change one, then `forma deploy` (the rebuild is needed because
  prerendered copy reads them at build time).
- Dependency bumps that cross a major need `pnpm install` in the repo and a
  migration before the API restarts — which is what `forma deploy` already does
  in that order.
- **A `deploy/Caddyfile` change needs an explicit reload.** The file is
  bind-mounted into the Caddy container, so a `git pull` updates it on disk while
  the running process keeps the policy it parsed at boot — and `forma deploy`
  does not recreate a container whose compose definition did not change. After
  pulling:
  ```bash
  docker compose --project-name forma-app --env-file deploy/.env \
    -f deploy/docker-compose.yml exec -T caddy caddy validate --config /etc/caddy/Caddyfile
  docker compose --project-name forma-app --env-file deploy/.env \
    -f deploy/docker-compose.yml restart caddy
  ```

The proxy owns no cache or security policy of its own: Next answers HTML with
`private, no-cache, no-store` and assets with `public, max-age=31536000,
immutable`, and the storefront emits its CSP/HSTS/COOP/Permissions-Policy from
`next.config.ts`. A blanket header added at Caddy appends a second value instead
of replacing the first — which is how a QA deploy once closed the edge cache on
the whole JS bundle and duplicated `referrer-policy`.

### Recreating one service by hand

The images are tagged by release (`forma/medusa:<sha>`, `forma/storefront:<sha>`)
and compose resolves `${RELEASE:-local}`. `forma deploy` exports `RELEASE`; a
hand-run `docker compose up -d --no-deps medusa` does not, so it silently starts
`forma/medusa:local` — a stale image that restart-loops on
`Could not find index.html in the admin build directory`, which reads like a
build defect rather than a wrong tag. Carry the tag:

```bash
RELEASE=$(git rev-parse --short HEAD) docker compose --project-name forma-app \
  --env-file deploy/.env -f deploy/docker-compose.yml up -d --force-recreate --no-deps medusa
```

And note the difference the other way: a **bind-mounted** file (the Caddyfile,
`deploy/caddy/aop`) is not part of the service definition, so changing it needs
`docker compose restart <service>`; `up -d` sees no change and leaves the old
process running.

### Origin pulls (Authenticated Origin Pulls)

The origin refuses any TLS connection that does not come through Cloudflare, and
the mechanism is a **client certificate**, not an address list: the platform
gateway rewrites the inbound source address, so a `remote_ip` allowlist refuses
real visitors (it was tried; everything answered 403).

Two halves, and both must exist:

- **Cloudflare**: SSL/TLS → Origin Server → Authenticated Origin Pulls →
  **Zone-level** on, with `deploy/caddy/aop/client.crt` and its private key
  uploaded. A zone-level toggle with **no certificate uploaded** presents nothing
  and is indistinguishable from "off" — that state cost one outage.
- **Origin**: `deploy/caddy/aop/rootca.crt` is mounted read-only and trusted
  through `trust_pool`; the `origin_pull` snippet is imported by all three sites.

Re-issuing the certificate (it expires 2028-12) means a new leaf signed by the
same CA (`deploy/caddy/aop/rootca.key`, gitignored, mode 600 — back it up) and a
fresh upload; the CA only changes if that key is lost.

Verify by pairing: the public URL answers 200 **and** a direct request from the
box's own egress address does not complete a handshake. `forma doctor` runs both.

## 6. Backups and the restore drill

`forma backup` dumps Postgres in custom format, **verifies the archive with
`pg_restore --list`**, writes a SHA-256 beside it, uploads both to the configured
S3-compatible bucket (R2, Supabase Storage, B2, MinIO — see the `BACKUP_R2_*` block
in `.env.example`), and prunes dumps after `BACKUP_KEEP_DAYS` (30, locally and,
with `--prune-remote`, off-box too). A dump that fails verification is deleted
rather than uploaded, because an unverified backup is worse than none.

**`forma doctor` fails while this is not working** — no bucket configured, a bucket
that will not list, or a newest remote object older than 36 hours. That is
deliberate: from cron's point of view an upload that silently stopped looks exactly
like one that works. Verify the round trip by hand once (a backup you have never
read back is a hope):

```bash
docker run --rm -v "$PWD/backups:/b" -e AWS_ACCESS_KEY_ID="$BACKUP_R2_ACCESS_KEY_ID" \
  -e AWS_SECRET_ACCESS_KEY="$BACKUP_R2_SECRET_ACCESS_KEY" -e AWS_S3_ADDRESSING_STYLE=path \
  amazon/aws-cli:latest --endpoint-url "$BACKUP_R2_ENDPOINT" \
  s3 cp "s3://$BACKUP_R2_BUCKET/$BACKUP_R2_PREFIX/<stamp>.dump" /b/pulled.dump
sha256sum backups/<stamp>.dump backups/pulled.dump     # must match
```

Restoring *from the bucket* is the same drill with one extra step — pull the dump
with `s3 cp` as above, then `forma restore backups/pulled.dump`.

**`forma restore-drill` does the whole round trip for you**: it pulls the newest
object back down from the bucket, checks it against the checksum stored beside it,
restores it into `<database>_restore`, compares row counts with the live shop, and
drops the throwaway database. It never writes to the live one. Run it after any
change to the backup path, and on a schedule you will actually keep — a restore
you have never tried is a hope, not a backup.

What this does not cover, on purpose: object storage. R2 keeps the photographs;
Postgres keeps the rows that point at them. That is why `verify:object-existence`
exists — a database restored into an empty bucket is not a recovery.

**Drill it once a quarter** (it takes ten minutes and it is the only way to know):

```bash
forma backup
forma restore deploy/backups/forma-<stamp>.dump     # restores to forma_medusa_restore
forma psql    # inspect the restored database, then drop it
```

## 7. Upgrading

```bash
# Application dependencies: in the repo, then deploy
pnpm update --latest          # or a targeted bump
pnpm typecheck && pnpm test && pnpm build
forma deploy                  # migrations run before the API restarts

# Operating system
sudo apt update && sudo apt full-upgrade
sudo reboot                   # containers come back via restart: unless-stopped

# Docker images (base images, Postgres minor, ClamAV)
forma deploy                  # rebuilds app images
docker compose --project-name forma-app --env-file deploy/.env -f deploy/docker-compose.yml pull
```

A Postgres **major** version bump is not a `pull` — it needs `pg_dump`/`pg_restore`
into a new volume. Plan it as a maintenance window, not an upgrade.

## 8. When something is wrong

| Symptom | First move |
| --- | --- |
| Storefront 502 | `forma status` → is `storefront` healthy? `forma logs storefront` |
| Checkout fails, API healthy | `forma logs medusa` → look for `STRIPE_` or webhook errors |
| Uploads rejected, no crash | ClamAV: `forma sandbox logs clamd`, then `forma doctor` (signature age) |
| 503 `MEDIA_NOT_CONFIGURED` | R2 variables in `deploy/.env` — the code refuses rather than pretending |
| Database connection errors | `forma status` → `postgres` healthy? else `forma logs postgres` |
| Disk filling | `docker system df`, then `docker image prune -f` and `forma backup` |
| Certificate expired | `forma doctor` — Caddy renews automatically; check DNS still points here |
| Everything slow after a deploy | `forma status` memory column — one container near its limit is the culprit |

### Why the memory ceilings, and how to change one

They are not a budget: the shop uses ~3.2 GB of 8 GB, and unused ceiling costs
nothing — it stays available to page cache and to the rest of the box. A ceiling
is there so that **the process that misbehaves is the one that dies**. Without
them the kernel's OOM killer picks by size, which usually means Postgres or
Medusa — the shop goes down because something else leaked. With them the
offending container is killed and `restart: unless-stopped` brings it back in a
couple of seconds while the rest keeps serving.

Which is also why Postgres has the most generous ceiling (1200m against ~1.0 GB
steady): it must never be the victim. The Node services are capped *below* their
ceilings via `--max-old-space-size` (Medusa 640 in 900, storefront 512 in 700),
so a leak is garbage-collected rather than SIGKILLed.

To change one, edit `mem_limit` — and the matching `--max-old-space-size` if it
is a Node service — then `forma up`. If `forma status` shows a service sitting
near its ceiling for a while, that is the signal to raise it, not a sign that the
limits were wrong.

**The one rule: the caps must sum to well under the box, not to the box.** A
cgroup limit is a per-container hard cap with no global arbitration — two
containers may each sit at their ceiling at the same time, and nothing stops
them. So a cap set that adds up to RAM does not make a small box safe; it moves
the kill back to the host OOM killer, which is exactly the uncontained failure
the caps were meant to remove. Today the caps total **3.76 GiB of 8 GiB (47%)**,
and **4.2 GiB (52%)** once Payload joins. On a 4 GB box the same set would be
94% before Payload and 105% after — the arithmetic, not an opinion, is why this
is an 8 GB machine.

## 9. What this setup is not

Honest limits, so nobody expects otherwise:

- **No high availability.** One app box. If it dies the shop is down until it
  boots. The mitigation is the restore drill, not a second box.
- **No point-in-time recovery.** Nightly dumps mean up to 24 hours of loss. If
  that becomes unacceptable, add WAL archiving (`pgBackRest`/`wal-g`) to R2 —
  the box has room, and it is a config change, not a re-architecture.
- **No CDN for HTML.** Cloudflare sits in front, but documents are `no-store` on
  purpose: a price must never be served from cache to the wrong visitor.
- **Patching is yours.** `unattended-upgrades` covers the OS security updates;
  Docker images are `forma deploy` plus the occasional `pull`.

Revisit the sizing when any of these becomes true: Payload CMS lands (adds
~0.5 GB), the parser joins the sandbox box, a deploy needs a migration longer
than a coffee, or the first month with real orders shows more than one
out-of-memory event in `journalctl -k | grep -i oom`.
