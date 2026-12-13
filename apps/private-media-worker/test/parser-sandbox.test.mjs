import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import {
  MeshSandboxError,
  failureCodeFor,
  meshParserArgs,
  parseParserDocument,
  parserEnvironment,
  resolveMeshSandboxMode,
  runMeshSandbox,
} from "../src/sandbox/adapter.ts"

/** The parser's venv, when a developer has installed it (see parser/README). */
const PARSER_PYTHON = process.env.PARSER_PYTHON ?? join(process.cwd(), "parser", ".venv", "bin", "python")
const hasParser = existsSync(PARSER_PYTHON)

const context = {
  job_id: "6f1a1c0e-5c3b-4b8f-9a6f-2f6a1b0c9d8e",
  asset_id: "qasset_01M8SZEM0000000000000000",
  spec_revision: 1,
  sha256: "a".repeat(64),
  extension: "stl",
}

test("the command line is the one PROTOCOL.md documents", () => {
  assert.deepEqual(meshParserArgs("/tmp/x/input.bin", context), [
    "-m",
    "forma_mesh_parser.main",
    "--input",
    "/tmp/x/input.bin",
    "--extension",
    "stl",
    "--expected-sha256",
    "a".repeat(64),
    "--job-id",
    context.job_id,
    "--asset-id",
    context.asset_id,
    "--spec-revision",
    "1",
  ])
})

test("the parser environment is an allowlist, not a copy of process.env", () => {
  const env = parserEnvironment("/tmp/work")
  assert.deepEqual(Object.keys(env).sort(), ["HOME", "LANG", "PATH", "PYTHONDONTWRITEBYTECODE", "TMPDIR"])
  assert.equal(env.HOME, "/tmp/work")
  assert.equal(env.TMPDIR, "/tmp/work")
  for (const name of ["R2_WORKER_SECRET_ACCESS_KEY", "MEDIA_RESULT_SECRET", "REDIS_URL"]) {
    assert.equal(env[name], undefined)
  }
})

test("exit codes map to the four reported failure codes", () => {
  const base = { code: 0, signal: null, timedOut: false, spawnError: false, stdout: "", stdoutBytes: 0, stderrBytes: 0 }
  assert.equal(failureCodeFor({ ...base, timedOut: true }), "timeout")
  assert.equal(failureCodeFor({ ...base, code: null, signal: "SIGKILL" }), "resource_limit")
  assert.equal(failureCodeFor({ ...base, code: 2 }), "sandbox_exit")
  assert.equal(failureCodeFor({ ...base, code: 3 }), "sandbox_exit")
  assert.equal(failureCodeFor({ ...base, code: 4 }), "transient_parser_error")
  assert.equal(failureCodeFor({ ...base, code: 1 }), "transient_parser_error")
})

test("only the last JSON line is a document", () => {
  assert.deepEqual(parseParserDocument('noise\n{"a":1}\n'), { a: 1 })
  assert.equal(parseParserDocument(""), null)
  assert.equal(parseParserDocument("{not json}"), null)
})

test("production refuses an unisolated parser; development allows it", () => {
  assert.equal(resolveMeshSandboxMode({ configured: "direct", nodeEnv: "development" }), "direct")
  assert.throws(
    () => resolveMeshSandboxMode({ configured: "direct", nodeEnv: "production" }),
    MeshSandboxError,
  )
  assert.equal(resolveMeshSandboxMode({ configured: "runsc", nodeEnv: "production" }), "runsc")
})

test("runsc without a runner fails closed instead of running unisolated", async () => {
  await assert.rejects(
    () => runMeshSandbox(new Uint8Array([1, 2, 3]), context, { mode: "runsc" }),
    (error) => error instanceof MeshSandboxError && error.code === "sandbox_exit",
  )
})

/**
 * A closed tetrahedron as a binary STL: four triangles, no shared index buffer,
 * which is what a real STL looks like (trimesh welds it before topology checks).
 */
function tetrahedronStl() {
  const vertices = [
    [0, 0, 0],
    [10, 0, 0],
    [0, 10, 0],
    [0, 0, 10],
  ]
  const faces = [
    [0, 1, 2],
    [0, 1, 3],
    [0, 2, 3],
    [1, 2, 3],
  ]
  const buffer = Buffer.alloc(84 + 50 * faces.length)
  buffer.write("FORMA test tetrahedron", 0, "ascii")
  buffer.writeUInt32LE(faces.length, 80)
  faces.forEach((face, index) => {
    let offset = 84 + index * 50 + 12
    for (const vertexIndex of face) {
      for (const value of vertices[vertexIndex]) {
        buffer.writeFloatLE(value, offset)
        offset += 4
      }
    }
  })
  return buffer
}

const pulled = tetrahedronStl()
const pulledSha = createHash("sha256").update(pulled).digest("hex")

test("the real parser turns a valid STL into a document", { skip: hasParser ? false : "parser venv not installed" }, async () => {
  const result = await runMeshSandbox(pulled, { ...context, sha256: pulledSha }, { pythonPath: PARSER_PYTHON })

  assert.equal(result.result, "valid")
  assert.equal(result.job_id, context.job_id)
  assert.equal(result.asset_id, context.asset_id)
  assert.equal(result.spec_revision, 1)
  assert.equal(result.input_sha256, pulledSha)
  assert.equal(result.triangle_count, 4)
  assert.equal(result.watertight, true)
  assert.equal(result.component_count, 1)
  assert.match(result.parser_version, /^\d+\.\d+\.\d+$/)
})

test("the real parser refuses a non-mesh file without a stack trace", { skip: hasParser ? false : "parser venv not installed" }, async () => {
  const junk = Buffer.from("this is not a mesh at all", "utf8")
  const result = await runMeshSandbox(
    junk,
    { ...context, sha256: createHash("sha256").update(junk).digest("hex") },
    { pythonPath: PARSER_PYTHON },
  )

  assert.equal(result.result, "rejected")
  assert.equal(result.reason, "E_MAGIC")
})

test("the real parser reports a digest disagreement as an infrastructure failure", { skip: hasParser ? false : "parser venv not installed" }, async () => {
  await assert.rejects(
    () => runMeshSandbox(pulled, { ...context, sha256: "c".repeat(64) }, { pythonPath: PARSER_PYTHON }),
    (error) => error instanceof MeshSandboxError && error.code === "sandbox_exit",
  )
})
