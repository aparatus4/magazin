# The mesh parser runner (sandbox box)

The only process that touches a hostile mesh. It runs `runsc` (gVisor) per job,
holds no storage/database/queue/mail credential, and is reachable only on the
private network by the media worker's HMAC-signed requests.

## Why a host-level service and not the worker container

`runsc` needs mount, namespace and cgroup privileges. The media worker runs with
`cap_drop: ALL`, a read-only root and no Docker socket; giving it those
privileges would make a parser escape a host-root escape **and** put the R2
credential on the same side of the boundary.

Measured on `forma-sandbox` (2026-12-13): rootless `runsc` was refused by Ubuntu
24.04's AppArmor restriction (`kernel.apparmor_restrict_unprivileged_userns=1`,
`fork/exec /proc/self/exe: permission denied`). Disabling a host-wide hardening
switch to make the runner unprivileged was rejected; the runner is root, but the
parser inside the sandbox is UID 10001 with an empty capability set, no network,
no host mounts beyond its read-only input, and no credential.

```
worker (app box, holds R2) --HMAC-signed bytes--> runner (sandbox box, root)
                                                     `runsc` (gVisor, 1.5 GiB, 2 cores, no net)
                                                       python3.12 + parser + 5 pinned deps
                                                     <-- one JSON line, <=64 KiB
```

## Files

| Path | What |
| --- | --- |
| `/opt/forma-parser/runner/` | `runner.js`, `runsc.js`, `mesh-protocol.js` (from the worker's `dist/`) |
| `/var/lib/forma-parser/bundle/` | `rootfs/` + `manifest.json` built by `parser/build-bundle.sh` |
| `/var/lib/forma-parser/state/` | `runsc --root` state, one directory per live sandbox |
| `/var/lib/forma-parser/jobs/` | per-job `input.bin` + `config.json`, removed after the run |
| `/etc/forma-parser/runner.env` | mode 600: the one HMAC secret and the paths |
| `/etc/systemd/system/forma-parser-runner.service` | the unit |

## Install

On the sandbox box, as root:

```bash
# 1. Build the bundle from the repo's parser/ directory (Docker is build-time only)
sudo /path/to/apps/private-media-worker/parser/build-bundle.sh \
  --source /path/to/apps/private-media-worker/parser \
  --output /tmp/forma-bundle

# 2. Stage the runner from the worker's built dist
mkdir -p /tmp/forma-release/runner
cp apps/private-media-worker/dist/sandbox/{runner.js,runsc.js,mesh-protocol.js} /tmp/forma-release/runner/
cp -a /tmp/forma-bundle /tmp/forma-release/bundle

# 3. Install (installs Node 24 from node:24.22-bookworm-slim if absent)
sudo PARSER_RUNNER_SECRET="$(openssl rand -hex 32)" \
  deploy/parser-runner/install.sh /tmp/forma-release
```

The script prints the health probe JSON. Copy the same secret into the app box's
`deploy/.env` as `PARSER_RUNNER_SECRET`, point `PARSER_RUNNER_URL` at
`http://10.0.0.3:8787`, and set `PARSER_SANDBOX_MODE=runsc` on the worker.

The secret never travels through argv in production: the collector is
`deploy/bin/collect-credential.sh`, which reads the value from a pipe and prints
only its length. Rotating it is one edit of `runner.env` plus a
`systemctl restart forma-parser-runner` and the matching worker value.

## Verify

```bash
# The runner's own probe: a real tetrahedron through gVisor and the parser.
curl -s http://10.0.0.3:8787/v1/health | python3 -m json.tool

# The Docker runtime registration (not used by the runner, but proof the box is ready)
docker run --rm --runtime=runsc hello-world

# The boundary: no network inside a job. A parser that opens a socket is a defect;
# this probe from the same rootfs must time out / refuse.
```

## Disk (the box bounds itself)

Nothing on this box is a container the app box could notice: a full root
filesystem makes no service unhealthy, it makes every parse fail. So the size of
the disk is a checkable number, not an assumption:

- the health payload above now carries `disk_total_bytes` and `disk_free_bytes`
  (measured per request with `statfs` on the bundle's filesystem), and the app
  box's `forma doctor` polls it over the private network once a morning — the
  only unattended monitor that will see a sandbox about to fill;
- `deploy/bin/prune.sh` is the one pruning policy, run by `forma deploy` on the
  app box and by a timer here. It removes dangling images, keeps the newest
  three releases of each `forma/*` repository, removes containers stopped for a
  week, clears `/tmp` staging older than a day, and drops the build cache
  entirely while the root filesystem is above 70 % (this engine's
  `--max-used-space` / `--reserved-space` caps are no-ops: they answer
  `Total: 0B` over a 16.52 GB cache, measured 2026-12-13). It never touches
  volumes, and Docker refuses to remove an image a running container uses.

`install.sh` installs it as `/usr/local/sbin/forma-prune` plus
`forma-prune.timer` (04:17 nightly, `Persistent=true` — a box that was off still
prunes once it is back) and runs one prune immediately. It also retires the
bootstrap `phuser` crontab line if one exists, so the two can never overlap.

| What | Size | Kept |
| --- | --- | --- |
| `/var/lib/forma-parser/bundle` + `bundle.prev` | 236 MiB each | exactly one rollback copy, by `install.sh` |
| `/tmp/forma-release` (install staging) | 236 MiB per install | removed after 24 h |
| `forma/mesh-parser-bundle` image + build cache | grows per bundle rebuild | newest 3 releases, 2 GB cache |
| stopped test containers (`docker run …`) | — | removed after 7 days |

```bash
systemctl list-timers forma-prune.timer     # when it last ran, when it runs next
sudo /usr/local/sbin/forma-prune            # run it now
docker system df && df -h /                 # what it is holding
```

## Limits

| Limit | Value | Where |
| --- | --- | --- |
| memory | 1.5 GiB (`memory.max`, `memory.swap.max=0`) | `src/sandbox/runsc.ts` |
| CPU | 2 cores (`cpu.max=200000 100000`) | same |
| PIDs | 64 | same |
| wall clock | 65 s in the runner, 60 s in the worker; parser's own budget 55 s | `runner.env` / `PARSER_TIMEOUT_MS` |
| input | 25 MiB | runner body cap + parser `E_SIZE` |
| stdout | 64 KiB | runner capture; a larger document is killed |
| tmpfs | 256 MiB, `noexec,nosuid,nodev` | OCI config |

`linux.resources.memory.limit` alone did **not** bound the sandbox on this
kernel/runsc build: a 512 MiB allocation survived a 256 MiB ceiling. Adding
`linux.resources.unified.memory.max` **and** `memory.swap.max=0` made the cgroup
kill it at the limit (exit 137). The runner maps 137 to `resource_limit`.

## Failure codes

| Exit | Meaning | Worker code |
| --- | --- | --- |
| 0 | a result document | validated + delivered |
| 2 | usage error | `sandbox_exit` |
| 3 | input unreadable / digest mismatch | `sandbox_exit` |
| 4 | parser internal error | `transient_parser_error` |
| 137 | cgroup OOM kill | `resource_limit` |
| signal | wall clock / external kill | `timeout` / `resource_limit` |

Nothing else is reported: a host error is never forwarded as a parser verdict.
