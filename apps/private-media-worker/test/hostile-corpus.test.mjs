import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFile, readdir } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { test } from "node:test"

import { MESH_REJECTION_REASONS, MESH_REVIEW_REASONS, MESH_VALID_RESULTS } from "../src/mesh-result.ts"

/**
 * The corpus's own gate.
 *
 * `scripts/verify-hostile-meshes.mjs` needs a gVisor runner, so CI cannot run
 * the fixtures themselves. This test is what CI *can* prove on every change:
 * the manifest and the committed bytes agree, every expectation is inside the
 * contract's vocabulary, the corpus still covers each reachable rejection
 * family, and nothing bulky or stray was committed beside it.
 */

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURES = join(HERE, "..", "parser", "test", "fixtures", "hostile")
const MANIFEST_PATH = join(FIXTURES, "manifest.json")
const FAILURE_CODES = ["timeout", "sandbox_exit", "resource_limit", "transient_parser_error"]
const GENERATORS = ["large-stl"]
const COMMITTED_MESH_EXTENSIONS = new Set(["stl", "obj", "3mf"])

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex")

async function load() {
  const manifest = JSON.parse(await readFile(MANIFEST_PATH, "utf8"))
  return manifest
}

function label(entry) {
  return entry.name
}

test("the manifest is well-formed and every name is unique", async () => {
  const manifest = await load()
  assert.equal(manifest.schema_version, 1)
  assert.equal(manifest.generator, "generate.py")
  assert.ok(Array.isArray(manifest.fixtures) && manifest.fixtures.length >= 20, "the corpus keeps its breadth")

  const names = manifest.fixtures.map((entry) => entry.name)
  assert.equal(new Set(names).size, names.length, "duplicate case names")

  const protocol = await readFile(join(FIXTURES, manifest.protocol), "utf8")
  assert.match(protocol, /## Rejection codes/)
  assert.match(protocol, /## Exit codes/)
})

test("every expectation belongs to the contract's own vocabulary", async () => {
  const manifest = await load()
  for (const entry of manifest.fixtures) {
    assert.ok(["mesh", "generated", "timeout", "allocator", "boundary"].includes(entry.kind), `${label(entry)}: kind`)
    assert.equal(typeof entry.attacks, "string")
    assert.ok(entry.attacks.length >= 20, `${label(entry)}: attacks must say what it attacks`)

    const expect = entry.expect
    assert.equal(typeof expect, "object", `${label(entry)}: expect`)
    if (entry.kind === "boundary") {
      // A boundary case is neither a mesh verdict nor a supervisor failure: it
      // asserts that the sandbox refused an escape, which the verifier proves
      // against the probe's own report.
      assert.equal(expect.boundary, "denied", `${label(entry)}: boundary`)
      assert.equal(expect.result, undefined, `${label(entry)}: a boundary case has no mesh result`)
      assert.equal(expect.supervisor, undefined, `${label(entry)}: a boundary case is not a supervisor failure`)
      continue
    }
    if ("supervisor" in expect) {
      assert.ok(FAILURE_CODES.includes(expect.supervisor), `${label(entry)}: ${expect.supervisor}`)
      assert.equal(expect.result, undefined, `${label(entry)}: a case is a mesh verdict or a supervisor failure, not both`)
    } else {
      assert.ok(MESH_VALID_RESULTS.includes(expect.result) || expect.result === "rejected", `${label(entry)}: ${expect.result}`)
      if (expect.result === "rejected") {
        assert.ok(MESH_REJECTION_REASONS.includes(expect.reason), `${label(entry)}: ${expect.reason}`)
      } else {
        assert.equal(expect.reason, undefined)
      }
      for (const reason of expect.reasons ?? []) {
        assert.ok(MESH_REVIEW_REASONS.includes(reason), `${label(entry)}: ${reason}`)
      }
    }
  }
})

test("every committed fixture exists and its bytes are the ones the manifest measured", async () => {
  const manifest = await load()
  let total = 0
  for (const entry of manifest.fixtures) {
    if (!entry.file) {
      assert.ok(entry.generate, `${label(entry)}: no file and no generator`)
      continue
    }
    const bytes = await readFile(join(FIXTURES, entry.file))
    assert.equal(bytes.byteLength, entry.bytes, `${label(entry)}: size drifted; regenerate with generate.py`)
    assert.equal(sha256(bytes), entry.sha256, `${label(entry)}: digest drifted; regenerate with generate.py`)
    total += bytes.byteLength
    if (entry.kind === "mesh") {
      assert.ok(COMMITTED_MESH_EXTENSIONS.has(entry.extension), `${label(entry)}: extension`)
      assert.ok(entry.file.endsWith(`.${entry.extension}`), `${label(entry)}: file/extension`)
    }
  }
  assert.ok(total < 300 * 1024, `the committed corpus is ${total} bytes; keep it under 300 KiB`)
})

test("bulky cases are generated at run time, never committed", async () => {
  const manifest = await load()
  for (const entry of manifest.fixtures.filter((item) => item.kind === "generated" || item.kind === "timeout")) {
    assert.equal(entry.file, null, `${label(entry)}: bulky fixtures must not be stored`)
    assert.ok(GENERATORS.includes(entry.generate), `${label(entry)}: unknown generator ${entry.generate}`)
    assert.equal(entry.sha256, undefined)
    assert.equal(entry.bytes, undefined)
  }
  const committed = await readdir(FIXTURES)
  assert.ok(!committed.some((name) => /large|over-max/i.test(name)), "a bulky fixture leaked into git")
})

test("the corpus still covers every reachable rejection family", async () => {
  const manifest = await load()
  const covered = new Set(manifest.fixtures.map((entry) => entry.expect.reason).filter(Boolean))
  for (const reason of ["E_MAGIC", "E_ARCHIVE", "E_BOMB", "E_XML", "E_REF", "E_COMPLEXITY", "E_GEOMETRY"]) {
    assert.ok(covered.has(reason), `no fixture expects ${reason}`)
  }
  // E_SIZE and E_TIMEOUT are parser-side verdicts a valid runner request cannot
  // reach: the runner's 25 MiB body cap refuses the object first, and the
  // supervisor's wall clock is below the parser's own 55 s deadline. Both are
  // pinned by tests at their own layer, not faked here.
  assert.ok(!covered.has("E_SIZE"), "E_SIZE is unreachable through the runner body cap; do not claim it")
  assert.ok(!covered.has("E_TIMEOUT"), "E_TIMEOUT needs the parser's own 55 s deadline; not a runner fixture")

  assert.ok(
    manifest.fixtures.some((entry) => entry.expect.result === "valid"),
    "a corpus of rejections needs a positive control",
  )
  assert.ok(
    manifest.fixtures.some((entry) => entry.expect.result === "review_required"),
    "the review path must be represented",
  )
  assert.ok(manifest.fixtures.some((entry) => entry.expect.supervisor === "timeout"))
  assert.ok(manifest.fixtures.some((entry) => entry.expect.supervisor === "resource_limit"))
})

test("no unlisted fixture is hiding beside the manifest", async () => {
  const manifest = await load()
  const listed = new Set(manifest.fixtures.map((entry) => entry.file).filter(Boolean))
  const allowed = new Set(["manifest.json", "generate.py", "README.md", ...listed])
  for (const name of await readdir(FIXTURES)) {
    assert.ok(allowed.has(name), `${name} is not in the manifest; add a case or delete it`)
  }
})

test("the resource allocator is inert on the host and needs no network", async () => {
  const manifest = await load()
  const allocator = manifest.fixtures.find((entry) => entry.kind === "allocator")
  assert.ok(allocator, "the corpus must keep the resource_limit proof")
  const source = await readFile(join(FIXTURES, allocator.file), "utf8")
  assert.match(source, /mmap\.mmap\(-1, size\)/)
  for (const forbidden of ["import socket", "import urllib", "import http", "import requests", "subprocess", "os.system"]) {
    assert.ok(!source.includes(forbidden), `the allocator must not use ${forbidden}`)
  }
  // It is run with the parser's argv replaced, so it is not a mesh and cannot
  // be sent to the runner's /v1/parse endpoint.
  assert.equal(allocator.extension, null)
})

test("the corpus covers both volume-ratio review reasons the parser can emit", async () => {
  const manifest = await load()
  const review = manifest.fixtures.filter((entry) => entry.expect.result === "review_required")
  const reasons = new Set(review.flatMap((entry) => entry.expect.reasons ?? []))
  for (const reason of ["volume_ratio_low", "volume_ratio_high", "multi_shell", "unknown_unit"]) {
    assert.ok(reasons.has(reason), `no fixture expects ${reason}`)
  }
  // The two ratio codes cannot both hold on one mesh, so the pair is two cases.
  for (const reason of ["volume_ratio_low", "volume_ratio_high"]) {
    const entry = review.find((item) => (item.expect.reasons ?? []).includes(reason))
    assert.ok(entry, `no fixture expects ${reason}`)
    assert.deepEqual(entry.expect.reasons, ["multi_shell", reason], `${label(entry)}: the contract's canonical order, deduplicated`)
  }
})

test("the boundary probe tries to leave the sandbox and prints no secret", async () => {
  const manifest = await load()
  const boundary = manifest.fixtures.find((entry) => entry.kind === "boundary")
  assert.ok(boundary, "the corpus must carry the boundary assertion, not just the comment")
  const source = await readFile(join(FIXTURES, boundary.file), "utf8")
  for (const attempt of ["socket.create_connection", "getaddrinfo", "/proc/self/environ", "/proc/mounts", "os.listdir(\"/input\")"]) {
    assert.ok(source.includes(attempt), `the probe no longer attempts ${attempt}`)
  }
  // One JSON line, and the canary is reported as a presence, never as a value.
  assert.match(source, /print\(json\.dumps\(report, sort_keys=True\)\)/)
  assert.match(source, /"canary_in_environ": CANARY in os\.environ/)
  assert.ok(!source.includes("os.environ.items()"), "the probe must not serialise the environment")
  assert.ok(!source.includes("os.environ.values()"), "the probe must not serialise the environment")
  // Like the allocator, it is not a mesh and cannot reach /v1/parse.
  assert.equal(boundary.extension, null)
})
