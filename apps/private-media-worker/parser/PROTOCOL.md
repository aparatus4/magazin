# Mesh parser protocol (PLAN.md §9.7 items 2567–2570)

The supervisor (`src/mesh-consumer.ts` in the parent package) and the parser
(`parser/src/forma_mesh_parser/`) are two processes with one narrow contract.
This file is that contract. Change it before changing either side.

## Threat model in one paragraph

Every byte the parser sees comes from a customer. It is untrusted: a valid
header may hide a compression bomb, an OBJ may reference a remote texture, a 3MF
may carry an XML entity declaration, and the mesh may contain NaN coordinates.
The parser runs with no network, no credentials, no environment beyond a fixed
allowlist, a private working directory, and a hard kill. It returns **JSON only**
— never a path, a raw mesh, a URL or a traceback. A hostile file is a *result*
(`result: "rejected"` with a stable code), not an exception.

## Invocation

The supervisor writes the object bytes to `input.bin` in a private temp
directory and runs:

```
python -m forma_mesh_parser.main \
  --input <abs path>/input.bin \
  --extension stl|obj|3mf \
  --expected-sha256 <64 lowercase hex> \
  --job-id <uuid> \
  --asset-id <opaque string> \
  --spec-revision <positive int>
```

| Rule | Value |
| --- | --- |
| Working directory | the private temp dir; the parser writes nothing outside it |
| Environment | `PATH`, `HOME`, `TMPDIR`, `LANG=C`, `PYTHONDONTWRITEBYTECODE=1` only |
| Network | none; `socket` use is a defect |
| Wall clock | 60 s, then the supervisor sends SIGKILL |
| Memory | 1.5 GiB cgroup (gVisor/microVM), 2 cores |
| stdin | closed |
| stdout | **exactly one line** of UTF-8 JSON, ≤ 64 KiB |
| stderr | optional diagnostics; the supervisor never logs its content, only a byte count |

## Exit codes

| Code | Meaning | Supervisor maps to |
| --- | --- | --- |
| 0 | a result document on stdout (any `result` discriminator) | validate + deliver |
| 2 | usage error (the supervisor passed bad arguments) | failure `sandbox_exit` |
| 3 | input unreadable, or its digest disagrees with `--expected-sha256` | failure `sandbox_exit` |
| 4 | internal error (unexpected exception in preflight or parse) | failure `transient_parser_error` |
| signal | SIGKILL at the wall clock, or the cgroup OOM killer | failure `timeout` / `resource_limit` |

The failure codes are the fixed four in `@forma/contracts/quote`
(`QUOTE_ANALYSIS_FAILURE_CODES`): `timeout`, `sandbox_exit`, `resource_limit`,
`transient_parser_error`. Nothing else may be reported.

## Output document

Exactly the V1 union in `packages/contracts/src/mesh-analysis.ts`
(`MeshAnalysisResultSchema`), and nothing extra — both shapes are `.strict()`:

```jsonc
// accepted input
{
  "schema_version": 1,
  "job_id": "<echoed>",
  "asset_id": "<echoed>",
  "spec_revision": 1,
  "input_sha256": "<the digest THIS process measured>",
  "parser_version": "1.0.0",
  "result": "valid" | "review_required",
  "unit": "mm" | "inch" | "unknown",
  "bounds_mm": { "x": 10.0, "y": 20.0, "z": 5.0 },
  "volume_mm3": 1234.5,
  "vertex_count": 36,
  "triangle_count": 12,
  "component_count": 1,
  "watertight": true,
  "manifold": true,
  "reasons": ["multi_shell", "open_shell"]
}

// refused input, with no geometry at all
{
  "schema_version": 1,
  "job_id": "<echoed>",
  "asset_id": "<echoed>",
  "spec_revision": 1,
  "input_sha256": "<the digest THIS process measured>",
  "parser_version": "1.0.0",
  "result": "rejected",
  "reason": "E_MAGIC"
}
```

`input_sha256` is what the parser measured, never what it was told to expect: a
disagreement is exit 3, so a substituted input cannot be reported as analysed.

`parser_version` is `forma_mesh_parser.__version__` and must be a
`MAJOR.MINOR.PATCH` string; Medusa keeps an allowlist, so bumping it is a
deployment decision, not a refactor.

## Rejection codes (the whole vocabulary)

| Code | When |
| --- | --- |
| `E_SIZE` | larger than 25 MiB, or a 3MF expansion over its caps |
| `E_MAGIC` | extension, magic bytes and structure disagree (a "solid" ASCII STL that is not, a 3MF that is not a ZIP) |
| `E_ARCHIVE` | ZIP defects: entry count, per-entry size over 32 MiB, a forged `file_size` (measured expansion ≠ declared), path depth/length, duplicates, absolute/`..` paths, encryption, symlinks, unsupported compression |
| `E_BOMB` | compression ratio over 20:1, or total expanded bytes over 128 MiB |

`E_SIZE` is the 25 MiB input cap only; a 3MF that expands over its caps is
`E_BOMB`, and a single oversized entry is `E_ARCHIVE`.
| `E_XML` | DTD/entities/external references, XML depth/element/attribute caps, malformed XML |
| `E_REF` | a remote or adjacent-file reference (OBJ `mtllib`/`usemtl` with an unresolved material, texture URL) |
| `E_COMPLEXITY` | over the triangle/vertex/component caps before allocation |
| `E_GEOMETRY` | non-finite coordinates, out-of-range magnitude, degenerate mesh |
| `E_TIMEOUT` | the parser's own internal budget expired before the supervisor's kill |
| `E_RESULT` | the parser could not produce a document it trusts |

## Caps (initial; PLAN.md §9.7 item 2569 owns them)

They live in `parser/src/forma_mesh_parser/limits.py` as constants, not
configuration: raising one is a resource/security decision with a §11 entry.

| Cap | Value |
| --- | --- |
| Input bytes | 25 MiB |
| Triangles / vertices | 750 000 each |
| Components reported | 10 000 |
| 3MF ZIP entries | 256 |
| 3MF entry uncompressed | 32 MiB |
| 3MF total uncompressed | 128 MiB |
| Compression ratio | 20:1 |
| Path depth / length | 8 / 240 bytes |
| XML part / depth / elements / attributes | 32 MiB / 64 / 600 000 / 32 |
| Coordinate magnitude | 100 000 mm |
| Parse wall clock (internal) | 55 s — below the supervisor's 60 s SIGKILL, so `E_TIMEOUT` is reachable as a result |
| OBJ line length | 8 KiB |

**The XML element cap is memory-derived.** `lxml` keeps one node per element,
and what a node costs depends on its attributes, so bytes cannot bound it: a
part of 4-byte `<v/>` elements could hold 2.6M nodes in 10 MiB. The cap was
measured on the real loader (`tools/measure_3mf_budget.py`, trimesh 5.2.2 +
lxml 6.2.1): peak RSS = 72 MiB + 1.46 MiB per 1,000 elements, i.e. a 200k-
triangle grid (300k elements) peaks at 511 MiB, a 400k-triangle one (600k) at
958 MiB, and a 750k-triangle one (1.12M) at 1,711 MiB — over the 1.5 GiB
sandbox. 600 000 elements is ~0.95 GiB, 62% of the sandbox. The same
measurement set the part cap to 32 MiB (one entry): 10 MiB refused a
200k-triangle model (13.6 MB part) that the intake policy says is in scope.
A 3MF therefore tops out near 400k grid triangles (1.5 elements/triangle) or
150k independent triangles (4 elements/triangle), not the 750k triangle cap —
the element budget, not the triangle cap, is what binds a 3MF.

## Geometry rules

1. Load with `trimesh.load(..., process=False, resolver=None, file_type=<ext>,
   allow_remote=False)` — no plugin discovery, no resolver, no network. The loader
   is handed the exact bytes this process hashed, never the path, so the digest
   it reports cannot be separated from the mesh it described by a second open.
   Before any loader sees a 3MF, every ZIP entry is decompressed once under the
   caps and its real expansion compared with the central directory.
2. Weld vertices deterministically **before** topology checks
   (`mesh.merge_vertices()`), then report post-weld counts. Watertightness
   computed from unmerged, per-triangle indices is a false negative.
3. `volume_mm3` is `abs(mesh.volume)` for a watertight mesh and `0.0` otherwise:
   a volume for an open shell is invented, and the contract has no field for
   "unknown". For a watertight mesh with a positive volume, the volume-to-box
   ratio is checked (§8.7.4 E8): below 1e-6 adds `volume_ratio_low` (a shell that
   encloses almost nothing for the box it spans), above 3× the box adds
   `volume_ratio_high` (a signed volume one solid cannot have). Both are review
   reasons, never rejections — the parser measured something real and is saying
   it does not trust the arithmetic.
4. `manifold` means no edge is used by more than two faces.
5. `component_count` comes from a connected-components pass over the welded
   mesh, capped at the reported maximum.
6. Unit handling: STL and OBJ are unitless → assume mm, report `"mm"`. A 3MF
   carries a unit; convert to mm for every known unit. A 3MF with a missing or
   unrecognised unit reports `"unknown"`, leaves bounds as authored, and always
   adds `unknown_unit` to `reasons` (so the result is `review_required`).
7. `reasons` is the review vocabulary only: `unknown_unit`, `non_manifold`,
   `open_shell`, `multi_shell`, `volume_ratio_low`, `volume_ratio_high`,
   `near_build_limit`. Any reason forces `review_required`. The parser never
   emits `near_build_limit` — the build envelope belongs to the process option
   and is applied server-side.
8. Never repair geometry silently. A file that cannot be described is
   `rejected` with `E_GEOMETRY`.
