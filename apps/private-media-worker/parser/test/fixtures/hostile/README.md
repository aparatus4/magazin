# Hostile mesh corpus

A standing regression for the gVisor mesh-parser boundary (`PLAN.md` §9.7 item
2568). Every case here is a file a customer could upload, or a resource edge the
boundary must map — and every case is cheap: the committed corpus is ~32 KB, the
two bulky fixtures are generated into a temp dir at run time, and the whole run
takes well under a minute on the sandbox box.

```bash
# From a checkout (run `pnpm install` once). A build is optional: `dist/` is
# used when it exists — that is the code that ships — and the source `.ts` is
# imported directly when it does not (Node 24 strips types).
pnpm --filter @forma/private-media-worker build
PARSER_RUNNER_URL=http://10.0.0.3:8787 PARSER_RUNNER_SECRET=… \
  pnpm --filter @forma/private-media-worker verify:hostile-meshes

# On the sandbox box, as root, using the deployed runner's own env file and
# local runsc for the cgroup proof:
sudo /usr/local/bin/node scripts/verify-hostile-meshes.mjs \
  --runner-env=/etc/forma-parser/runner.env --resource-edges=require
```

CI has no gVisor host. The script then prints one
`{"event":"hostile-corpus.skipped","reason":"PARSER_RUNNER_URL and
PARSER_RUNNER_SECRET are unset"}` line and exits **2**; the CI step turns that
into a named `::notice::`. It never passes silently: exit 0 means every fixture
ran and matched.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | every runnable fixture matched the contract |
| 1 | a fixture failed, or its document broke the contract |
| 2 | skipped: no runner configured (the `::notice::` CI path) |
| 3 | skipped: `--resource-edges=require` but runsc/bundle/root are absent |
| 4 | refused: `direct` mode has no isolation, so the suite is not green |

## The two failure vocabularies

A hostile **file** is a *result* the parser measured, not an exception. It comes
back as `result: "rejected"` with a `reason` from `MESH_REJECTION_REASONS`
(`E_MAGIC`, `E_ARCHIVE`, `E_BOMB`, `E_XML`, `E_REF`, `E_COMPLEXITY`,
`E_GEOMETRY`, …). It exits 0 and writes exactly one JSON line.

A **resource edge** is infrastructure: the parser never produces it. The
supervisor maps the wall clock and the cgroup kill to one of
`QUOTE_ANALYSIS_FAILURE_CODES` (`timeout`, `sandbox_exit`, `resource_limit`,
`transient_parser_error`). Expecting `E_GEOMETRY` as a `failure_code` (or
`resource_limit` as a mesh reason) would pin the wrong layer, so the manifest's
`expect` says which one it is.

## The fixtures

`manifest.json` is the authority; `generate.py` is its writer and the readable
definition of every byte. Expected codes below are what the *real parser*
produced when the corpus was generated (`python3 generate.py --check`).

| Case | Attacks | Expected |
| --- | --- | --- |
| `valid-tetrahedron` | positive control — a well-formed mesh must still be accepted | `valid` |
| `unknown-unit-3mf` | a valid 3MF with no `unit` attribute | `review_required` + `unknown_unit` |
| `nan-coordinate` | a binary STL with a NaN vertex | `E_GEOMETRY` |
| `magnitude-over-cap` | a coordinate at 150,000 mm (cap 100,000) | `E_GEOMETRY` |
| `truncated-stl` | declared triangle count vs bytes disagree | `E_MAGIC` |
| `triangle-count-over-cap` | an 84-byte header claiming 2,000,000 triangles | `E_COMPLEXITY` |
| `png-named-stl` | a PNG under a `.stl` name | `E_MAGIC` |
| `ascii-lie` | `solid` header, not an ASCII STL | `E_MAGIC` |
| `remote-texture-obj` | `mtllib http://evil.example/steal.mtl` | `E_REF` |
| `mtllib-local-obj` | `mtllib cube.mtl` (adjacent file, no resolver) | `E_REF` |
| `nan-vertex-obj` | an OBJ vertex written `nan` | `E_GEOMETRY` |
| `face-index-out-of-range` | an OBJ face index past the vertex list | `E_GEOMETRY` |
| `line-over-8k` | a 9 KB OBJ line | `E_MAGIC` |
| `doctype-3mf` | a `<!DOCTYPE>` in the model part | `E_XML` |
| `entity-expansion-3mf` | nested entity declarations | `E_XML` |
| `deep-xml-3mf` | 200 nested elements (cap 64) | `E_XML` |
| `attribute-flood-3mf` | 40 attributes on one element (cap 32) | `E_XML` |
| `path-traversal-3mf` | a ZIP entry named `../../escape.model` | `E_ARCHIVE` |
| `absolute-path-3mf` | a ZIP entry named `/etc/3dmodel.model` | `E_ARCHIVE` |
| `duplicate-path-3mf` | `3D/3dmodel.model` and `3D/./3dmodel.model` | `E_ARCHIVE` |
| `symlink-3mf` | a ZIP entry with symlink external attributes | `E_ARCHIVE` |
| `compression-bomb-3mf` | 4 MiB of zeros deflated into ~5 KB | `E_BOMB` |
| `encrypted-zip-3mf` | a ZipCrypto-encrypted model part, so an unzip would ask for a password | `E_ARCHIVE` |
| `thin-shell-3mf` | a paper-thin closed shell: ~3e-5 mm³ of signed volume in a 1000 mm³ box | `review_required` + `multi_shell`, `volume_ratio_low` |
| `self-intersecting-volume-3mf` | 19 concentric shells: ~5512 mm³ inside a 1000 mm³ box | `review_required` + `multi_shell`, `volume_ratio_high` |
| `wall-clock-kill` | a legal 500k-triangle STL, generated, run under a sub-runtime budget | supervisor `timeout` |
| `resource-allocator` | a 2 GiB allocator in the same OCI spec, local only | supervisor `resource_limit` |
| `sandbox-boundary` | a program that tries to reach a host, resolve DNS, read the env for a secret and open host paths, in the same OCI spec, local only | every attempt refused |

One case is deliberately **not** claimed: `E_SIZE`. The runner's 25 MiB body cap
refuses an over-cap object before the parser starts (and a destroyed upload
surfaces as a transport failure, not a verdict), while the worker's read-side
cap keeps such an object from reaching the sandbox at all. That envelope is
D-40's, pinned by the worker's reader tests, not by a mesh fixture. `E_TIMEOUT`
is the parser's own 55 s internal deadline, below the supervisor's 60 s kill; no
fixture can legally outlive one loader call that long, so the supervisor's
`timeout` is pinned instead — by giving a legal mesh a smaller budget than its
measured parse time (and measuring it first, so a fixture that never parses
cannot fake the kill).

## How the resource edges are proved

The parser's own caps keep a legal mesh below 1.5 GiB — a 2 GiB mesh cannot be
produced from the intake envelope, which is why the cgroup proof replaces the
sandbox argv with `resource-allocator.py` and runs it under the **same**
`meshOciConfig` and `meshRunscArgv` the runner uses. The verdict is asserted
through the supervisor's `failureCodeFor` (exit 137 → `resource_limit`), not
through the parser binary, which is never executed for this case. This is the
same measured proof as `scripts/verify-runsc-limits.mjs`, now part of the
standing corpus.

`wall-clock-kill` runs twice: once with the production budget to measure that
the mesh is legal and how long it takes, then with `max(1000 ms, 40 % of
measured)` to prove `parseRunnerResponse` maps `timed_out` to `timeout`. The
output records both times.

## How the boundary is proved

`PROTOCOL.md` says the parser runs with no network, an environment allowlist and
one read-only input bind. Until `sandbox-boundary` existed, that was a statement
about the OCI spec rather than a test of it. The case runs `boundary.py` under
the **same** `meshOciConfig`/`meshRunscArgv` as the parser (only `process.args`
is replaced), and the program tries to leave:

| Attempt | Refusal it must get |
| --- | --- |
| TCP to `10.0.0.1:53`, `1.1.1.1:53`, `127.0.0.1:8787` | no connection, and at least one errno in the routing class (`ENETUNREACH`/`EHOSTUNREACH`/`ENETDOWN`) |
| `getaddrinfo("example.com")` | fails |
| `os.environ` and `/proc/self/environ` | keys are a subset of the spec's own allowlist (CPython's own `LC_CTYPE` coercion aside); a canary named by `PARSER_RUNNER_SECRET` is absent from both |
| `/etc/forma-parser/runner.env`, `/var/lib/forma-parser/{bundle/manifest.json,jobs}` | unreadable |
| `/input` | `input.bin` is readable; the directory itself cannot be enumerated (traverse-only); a write there is refused read-only |
| write to `/usr/local/lib` | refused; `/proc/mounts` shows `/` and `/input` as `ro` |
| `/proc/1/cmdline` | the sandbox's own process, not the host's init |

Two assertions keep it from passing vacuously: the writable `/tmp` **must** be
writable (a sandbox where nothing works would satisfy every refusal for the
wrong reason), and the environment is derived from `meshOciConfig` rather than
copied, so adding a variable to the spec widens the test automatically.

`--mode=direct --allow-unsandboxed` runs the same program with no boundary and
requires all four leaks — network, DNS, environment, host mount — to be observed
(`boundary_problems_detected` counts them). If the probe stops being able to
detect a leak, that control fails and says which one, so the sandbox case cannot
quietly become a green line that proves nothing.

## Removing the sandbox must not pass

```bash
NODE_ENV=development \
  node scripts/verify-hostile-meshes.mjs --mode=direct --allow-unsandboxed \
  --python=apps/private-media-worker/parser/.venv/bin/python
```

The fixtures still produce the same parser verdicts (they are parser behaviour),
which is exactly why an unsandboxed run must not be green. The script prints
each case, then `{"event":"hostile-corpus.unsandboxed",…}` and exits **4**. It
never reports success without a boundary.

## Adding the next one

1. Add a builder to `generate.py`'s `CASES` with `name`, `file`, `extension`,
   `kind: "mesh"`, `attacks`, and the `expect` you believe the contract says.
2. Run `python3 generate.py --check`. It writes the fixture and the manifest,
   runs every committed mesh through the real parser, and fails on a mismatch.
   If the observed code differs, decide which is wrong — the fixture or the
   expectation — before touching either.
3. Run `node --test test/hostile-corpus.test.mjs`; it pins the bytes, the
   vocabulary, the coverage set and the 300 KiB budget.
4. Run the suite against the runner. A new case must show up in the output by
   name with its expected and observed code, and must fail when the code is
   wrong: copy `manifest.json` to a temp file, flip one `expect`, and run
   `HOSTILE_CORPUS_MANIFEST=/tmp/manifest.json … --case=<name>`; exit 1 is the
   proof the harness is not just printing green lines.
5. If it is a resource edge rather than a file, teach the verifier its `kind`;
   keep the proof on the supervisor side.

Never commit a file that is itself dangerous to open: the bomb is 4 MiB of zeros
deflated, the large mesh and the over-cap object are generated. Keep fixtures
under a few hundred KB together.
