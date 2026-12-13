import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { test } from "node:test"

import { runMeshSandbox, probeMeshSandbox, MeshSandboxError } from "../src/sandbox/adapter.ts"
import {
  RUNSC_CPU_PERIOD,
  RUNSC_CPU_QUOTA,
  RUNSC_MEMORY_BYTES,
  RUNSC_PIDS,
  RUNSC_TMP_BYTES,
  RUNSC_UID,
  canonicalRequest,
  meshOciConfig,
  meshRunscArgv,
  parseRunnerResponse,
  runnerHeaders,
  verifyRunnerRequest,
} from "../src/sandbox/runsc.ts"
import { failureCodeFor, tetrahedronStl } from "../src/sandbox/mesh-protocol.ts"

const context = {
  job_id: "6f1a1c0e-5c3b-4b8f-9a6f-2f6a1b0c9d8e",
  asset_id: "qasset_01M8SZEM0000000000000000",
  spec_revision: 3,
  sha256: "a".repeat(64),
  extension: "stl",
}

const SECRET = "runner-secret-".padEnd(48, "x")

test("the runsc argv carries the boundary flags and nothing writable", () => {
  assert.deepEqual(
    meshRunscArgv({ containerId: "fm-1", bundlePath: "/var/lib/forma-parser/jobs/job-1", stateRoot: "/var/lib/forma-parser/state" }),
    [
      "--root",
      "/var/lib/forma-parser/state",
      "--network=none",
      "--platform=systrap",
      "run",
      "--bundle",
      "/var/lib/forma-parser/jobs/job-1",
      "fm-1",
    ],
  )
})

test("the OCI spec is the one the runner executes: caps, limits, input and tmpfs", () => {
  const spec = meshOciConfig({
    rootfsPath: "/var/lib/forma-parser/bundle/rootfs",
    jobDir: "/var/lib/forma-parser/jobs/job-1",
    context,
  })

  const processSpec = spec.process
  assert.equal(processSpec.terminal, false)
  assert.deepEqual(processSpec.user, { uid: RUNSC_UID, gid: RUNSC_UID })
  assert.deepEqual(processSpec.capabilities, {
    bounding: [],
    effective: [],
    inheritable: [],
    permitted: [],
    ambient: [],
  })
  assert.equal(processSpec.noNewPrivileges, true)
  assert.deepEqual(processSpec.args, [
    "/usr/local/bin/python3",
    "-m",
    "forma_mesh_parser.main",
    "--input",
    "/input/input.bin",
    "--extension",
    "stl",
    "--expected-sha256",
    context.sha256,
    "--job-id",
    context.job_id,
    "--asset-id",
    context.asset_id,
    "--spec-revision",
    "3",
  ])
  assert.deepEqual(processSpec.env, [
    "PATH=/usr/local/bin:/usr/bin:/bin",
    "HOME=/tmp",
    "TMPDIR=/tmp",
    "LANG=C",
    "PYTHONDONTWRITEBYTECODE=1",
  ])

  assert.equal(spec.root.readonly, true)
  assert.deepEqual(spec.linux.resources.memory, { limit: RUNSC_MEMORY_BYTES, swap: 0 })
  assert.equal(spec.linux.resources.cpu.quota, RUNSC_CPU_QUOTA)
  assert.equal(spec.linux.resources.cpu.period, RUNSC_CPU_PERIOD)
  assert.equal(spec.linux.resources.pids.limit, RUNSC_PIDS)
  // The measured requirement: without unified memory.swap.max a 512 MiB
  // allocation survived a 256 MiB ceiling.
  assert.deepEqual(spec.linux.resources.unified, {
    "memory.max": String(RUNSC_MEMORY_BYTES),
    "memory.swap.max": "0",
  })

  const input = spec.mounts.find((mount) => mount.destination === "/input")
  assert.deepEqual(input, {
    destination: "/input",
    type: "bind",
    source: "/var/lib/forma-parser/jobs/job-1",
    options: ["rbind", "ro", "nosuid", "noexec", "nodev"],
  })
  const tmp = spec.mounts.find((mount) => mount.destination === "/tmp")
  assert.equal(tmp.type, "tmpfs")
  assert.ok(tmp.options.includes("noexec"))
  assert.ok(tmp.options.includes(`size=${RUNSC_TMP_BYTES}`))
  assert.ok(spec.linux.namespaces.some((namespace) => namespace.type === "network"))
})

test("the signature binds every field the runner acts on", () => {
  const body = Buffer.from("mesh bytes")
  const now = 1_760_000_000_000
  const headers = runnerHeaders({ secret: SECRET, body, context, now, nonce: "b".repeat(32) })

  const verified = verifyRunnerRequest({ secret: SECRET, headers, body, now })
  assert.equal(verified.ok, true)
  assert.deepEqual(verified.context, context)

  // A changed field, a stale clock, a swapped body and a replay are all refused.
  assert.equal(verifyRunnerRequest({ secret: SECRET, headers, body, now: now + 120_000 }).ok, false)
  assert.equal(verifyRunnerRequest({ secret: SECRET, headers, body: Buffer.from("other"), now }).ok, false)
  assert.equal(
    verifyRunnerRequest({ secret: "other".padEnd(48, "y"), headers, body, now }).ok,
    false,
  )
  const seen = new Set()
  const first = verifyRunnerRequest({
    secret: SECRET,
    headers,
    body,
    now,
    seenNonce: (nonce) => {
      if (seen.has(nonce)) return true
      seen.add(nonce)
      return false
    },
  })
  const replay = verifyRunnerRequest({
    secret: SECRET,
    headers,
    body,
    now,
    seenNonce: (nonce) => {
      if (seen.has(nonce)) return true
      seen.add(nonce)
      return false
    },
  })
  assert.equal(first.ok, true)
  assert.equal(replay.ok, false)

  assert.equal(
    canonicalRequest({ timestamp: "1", nonce: "n", bodySha256: "b".repeat(64), wallTimeMs: 60_000, context }).split("\n")[0],
    "forma-mesh-parser.v1",
  )
})

test("the exit-code table maps only the four reported failure codes", () => {
  const base = { code: 0, signal: null, timedOut: false, spawnError: false, stdout: "", stdoutBytes: 0, stderrBytes: 0 }
  assert.equal(failureCodeFor({ ...base, timedOut: true }), "timeout")
  assert.equal(failureCodeFor({ ...base, code: null, signal: "SIGKILL" }), "resource_limit")
  assert.equal(failureCodeFor({ ...base, code: 137 }), "resource_limit")
  assert.equal(failureCodeFor({ ...base, code: 2 }), "sandbox_exit")
  assert.equal(failureCodeFor({ ...base, code: 3 }), "sandbox_exit")
  assert.equal(failureCodeFor({ ...base, code: 134 }), "sandbox_exit")
  assert.equal(failureCodeFor({ ...base, code: 4 }), "transient_parser_error")
  assert.equal(failureCodeFor({ ...base, code: 1 }), "transient_parser_error")
})

const document = {
  schema_version: 1,
  job_id: context.job_id,
  asset_id: context.asset_id,
  spec_revision: 3,
  input_sha256: context.sha256,
  parser_version: "1.0.0",
  result: "valid",
  unit: "mm",
  bounds_mm: { x: 10, y: 10, z: 10 },
  volume_mm3: 166.666,
  vertex_count: 4,
  triangle_count: 4,
  component_count: 1,
  watertight: true,
  manifold: true,
  reasons: [],
}

function successfulRunner(payload = document) {
  return async (url, init) => {
    const verified = verifyRunnerRequest({
      secret: SECRET,
      headers: init.headers,
      body: Buffer.from(init.body),
      now: Date.now(),
    })
    assert.equal(verified.ok, true, verified.reason)
    return new Response(
      JSON.stringify({
        version: 1,
        exit_code: 0,
        signal: null,
        timed_out: false,
        stdout: JSON.stringify(payload),
        stdout_bytes: Buffer.byteLength(JSON.stringify(payload)),
        stderr_bytes: 0,
        oversized: false,
        duration_ms: 12,
        container_id: "fm-test",
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    )
  }
}

test("the runsc mode sends one signed job and validates the document", async () => {
  let seen = null
  const fakeFetch = successfulRunner()
  const result = await runMeshSandbox(Buffer.from("mesh"), context, {
    mode: "runsc",
    runnerUrl: "http://10.0.0.3:8787",
    runnerSecret: SECRET,
    fetch: async (url, init) => {
      seen = { url: String(url), init }
      return await fakeFetch(url, init)
    },
  })
  assert.equal(seen.url, "http://10.0.0.3:8787/v1/parse")
  assert.equal(seen.init.method, "POST")
  assert.equal(seen.init.headers["x-forma-job-id"], context.job_id)
  assert.equal(result.result, "valid")
  assert.equal(result.triangle_count, 4)
})

test("a runner error is one of the four failure codes, never a raw HTTP status", async () => {
  const cases = [
    [401, "sandbox_exit"],
    [429, "transient_parser_error"],
    [503, "transient_parser_error"],
  ]
  for (const [status, code] of cases) {
    await assert.rejects(
      () =>
        runMeshSandbox(Buffer.from("mesh"), context, {
          mode: "runsc",
          runnerUrl: "http://10.0.0.3:8787",
          runnerSecret: SECRET,
          fetch: async () => new Response(JSON.stringify({ error: "x" }), { status }),
        }),
      (error) => error instanceof MeshSandboxError && error.code === code,
      `status ${status}`,
    )
  }
})

test("a runner report over the stdout cap is refused before parsing", () => {
  assert.throws(
    () =>
      parseRunnerResponse(
        200,
        {
          version: 1,
          exit_code: 0,
          signal: null,
          timed_out: false,
          stdout: "{}",
          stdout_bytes: 70 * 1024,
          stderr_bytes: 0,
          oversized: false,
          duration_ms: 1,
          container_id: "fm-test",
        },
        { maxStdoutBytes: 64 * 1024 },
      ),
    (error) => error.code === "sandbox_exit",
  )
  assert.throws(
    () =>
      parseRunnerResponse(
        200,
        {
          version: 1,
          exit_code: 137,
          signal: null,
          timed_out: false,
          stdout: "",
          stdout_bytes: 0,
          stderr_bytes: 0,
          oversized: false,
          duration_ms: 1,
          container_id: "fm-test",
        },
        { maxStdoutBytes: 64 * 1024 },
      ),
    (error) => error.code === "resource_limit",
  )
})

test("the boot probe in runsc mode is a real parse, not an import check", async () => {
  const probe = tetrahedronStl()
  const probeContext = {
    job_id: "6f1a1c0e-5c3b-4b8f-9a6f-2f6a1b0c9d8e",
    asset_id: "qasset_boot_probe",
    spec_revision: 1,
    sha256: createHash("sha256").update(probe).digest("hex"),
    extension: "stl",
  }
  const probeDocument = { ...document, input_sha256: probeContext.sha256, asset_id: probeContext.asset_id }
  const version = await probeMeshSandbox({
    mode: "runsc",
    runnerUrl: "http://10.0.0.3:8787",
    runnerSecret: SECRET,
    fetch: successfulRunner(probeDocument),
  })
  assert.equal(version, "1.0.0")
})

test("runsc without a runner fails closed instead of running unisolated", async () => {
  await assert.rejects(
    () => runMeshSandbox(Buffer.from([1, 2, 3]), context, { mode: "runsc" }),
    (error) => error instanceof MeshSandboxError && error.code === "sandbox_exit",
  )
})
