#!/usr/bin/env node
/**
 * Live proof for the gVisor parser boundary (PLAN §9.7 item 2568).
 *
 * Run it where the worker runs, with PARSER_RUNNER_URL and PARSER_RUNNER_SECRET
 * set. It exercises the real `runMeshSandbox` path in `runsc` mode:
 *
 *   node scripts/verify-runsc.mjs
 *
 * It prints one JSON line per case and exits non-zero on an unexpected outcome.
 * It never prints the input bytes or the runner secret.
 */
import { createHash } from "node:crypto"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

const dist = process.env.WORKER_DIST ?? join(import.meta.dirname, "..", "dist")
const adapter = await import(pathToFileURL(join(dist, "sandbox", "adapter.js")).href)
const protocol = await import(pathToFileURL(join(dist, "sandbox", "mesh-protocol.js")).href)

const runnerUrl = process.env.PARSER_RUNNER_URL
const runnerSecret = process.env.PARSER_RUNNER_SECRET
if (!runnerUrl || !runnerSecret) {
  console.error("PARSER_RUNNER_URL and PARSER_RUNNER_SECRET are required")
  process.exit(2)
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex")
const contextFor = (bytes) => ({
  job_id: "6f1a1c0e-5c3b-4b8f-9a6f-2f6a1b0c9d8e",
  asset_id: "qasset_runsc_proof",
  spec_revision: 1,
  sha256: sha256(bytes),
  extension: "stl",
})

const results = []
async function exercise(name, input, context, expectation) {
  const started = Date.now()
  try {
    const result = await adapter.runMeshSandbox(input, context, {
      mode: "runsc",
      runnerUrl,
      runnerSecret,
      wallTimeMs: Number(process.env.PARSER_TIMEOUT_MS ?? 60_000),
    })
    const outcome = { case: name, result: result.result, reason: result.reason ?? null, ms: Date.now() - started }
    results.push({ ...outcome, expected: expectation })
    console.log(JSON.stringify(outcome))
  } catch (error) {
    const outcome = {
      case: name,
      error: error instanceof Error ? error.name : "unknown",
      code: error?.code ?? null,
      ms: Date.now() - started,
    }
    results.push({ ...outcome, expected: expectation })
    console.log(JSON.stringify(outcome))
  }
}

const tetrahedron = protocol.tetrahedronStl()
const bootVersion = await adapter.probeMeshSandbox({ mode: "runsc", runnerUrl, runnerSecret })
console.log(JSON.stringify({ case: "boot isolation probe (the function index.ts calls)", parser_version: bootVersion }))
await exercise("valid tetrahedron STL", tetrahedron, contextFor(tetrahedron), "valid")

const nanStl = Buffer.from(tetrahedron)
nanStl.writeUInt32LE(0x7fc00000, 96) // first coordinate of the first vertex
await exercise("NaN coordinate STL", nanStl, contextFor(nanStl), "rejected E_GEOMETRY")

const remoteObj = Buffer.from(
  "mtllib http://evil.example/steal.mtl\nv 0 0 0\nv 10 0 0\nv 0 10 0\nf 1 2 3\n",
  "utf8",
)
await exercise(
  "external-reference OBJ",
  remoteObj,
  { ...contextFor(remoteObj), extension: "obj" },
  "rejected E_REF",
)

const failed = results.filter((entry) => {
  if (entry.expected.startsWith("rejected")) {
    const reason = entry.expected.split(" ")[1]
    return entry.result !== "rejected" || entry.reason !== reason
  }
  return entry.result !== entry.expected
})

/*
 * The wall-clock kill. The production budget is 60 s (`PARSER_WALL_TIME_MS`),
 * and the parser's own cap is 55 s, so a fixture that stays *inside one loader
 * call* for >60 s does not exist under the parser's caps. What is provable is
 * the mechanism: a mesh that takes N ms is given a budget below N and must be
 * killed with `timeout`, not returned as a partial result.
 */
if (process.env.PROOF_TIMEOUT !== "0") {
  const triangles = 500_000
  const large = Buffer.alloc(84 + 50 * triangles)
  large.write("FORMA large proof STL", 0, "ascii")
  large.writeUInt32LE(triangles, 80)
  for (let i = 0; i < triangles; i += 1) {
    const offset = 84 + i * 50 + 12
    // A fan of unit triangles around a moving origin: finite, non-degenerate,
    // and enough unique vertices to make the parser work for a measurable time.
    const x = (i % 1000) * 0.01
    const y = Math.floor(i / 1000) * 0.01
    const values = [x, y, 0, x + 1, y, 0, x, y + 1, 0]
    for (let v = 0; v < 9; v += 1) large.writeFloatLE(values[v], offset + v * 4)
  }
  const largeContext = contextFor(large)
  const measuredStart = Date.now()
  try {
    const measured = await adapter.runMeshSandbox(large, largeContext, {
      mode: "runsc",
      runnerUrl,
      runnerSecret,
      wallTimeMs: 60_000,
    })
    const measuredMs = Date.now() - measuredStart
    console.log(JSON.stringify({ case: "large STL (measure)", result: measured.result, ms: measuredMs }))
    const budget = Math.max(1_000, Math.floor(measuredMs * 0.4))
    const timeoutStart = Date.now()
    try {
      await adapter.runMeshSandbox(large, largeContext, {
        mode: "runsc",
        runnerUrl,
        runnerSecret,
        wallTimeMs: budget,
      })
      const outcome = { case: "wall-clock kill", error: "none", code: null, ms: Date.now() - timeoutStart }
      results.push(outcome)
      console.log(JSON.stringify(outcome))
    } catch (error) {
      const outcome = {
        case: "wall-clock kill",
        error: error instanceof Error ? error.name : "unknown",
        code: error?.code ?? null,
        budget_ms: budget,
        ms: Date.now() - timeoutStart,
      }
      results.push(outcome)
      console.log(JSON.stringify(outcome))
    }
  } catch (error) {
    const outcome = { case: "large STL (measure)", error: error instanceof Error ? error.name : "unknown", code: error?.code ?? null, ms: Date.now() - measuredStart }
    results.push(outcome)
    console.log(JSON.stringify(outcome))
  }
}

const timeoutCase = results.find((entry) => entry.case === "wall-clock kill")
if (timeoutCase && timeoutCase.code !== "timeout") process.exitCode = 1
process.exit(failed.length === 0 && (process.exitCode ?? 0) === 0 ? 0 : 1)
