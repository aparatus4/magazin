#!/usr/bin/env node
/**
 * The hostile mesh corpus, run through the real gVisor boundary.
 *
 *   pnpm --filter @forma/private-media-worker verify:hostile-meshes
 *
 * Every case in `parser/test/fixtures/hostile/manifest.json` is sent to the
 * host-level parser runner over the same HMAC-signed channel production uses,
 * and the answer is checked against the *contract*, not the implementation:
 *
 *   - a mesh verdict is `result: "rejected"` with a reason from
 *     `MESH_REJECTION_REASONS`, exactly one JSON line on stdout, exit 0;
 *   - a boundary refusal is one of `QUOTE_ANALYSIS_FAILURE_CODES`
 *     (`timeout`, `sandbox_exit`, `resource_limit`, `transient_parser_error`),
 *     produced by the supervisor's own mapping functions;
 *   - a positive control (`valid`) proves the suite did not simply reject
 *     everything.
 *
 * Two vocabularies, on purpose: a hostile *file* is a mesh result the parser
 * measured, while a wall-clock or cgroup refusal is an infrastructure failure
 * the supervisor maps. A suite that expected `E_GEOMETRY` to arrive as
 * `failure_code` (or the reverse) would pin the wrong layer.
 *
 * Exit codes:
 *   0  every runnable case passed
 *   1  a case failed, or a document broke the contract
 *   2  skipped: no runner configured (CI has no gVisor host — see the CI step)
 *   3  skipped: the requested resource edges cannot run on this host
 *   4  refused: `direct` mode has no isolation, so the suite is not green
 *
 * Nothing here prints the runner secret or the input bytes.
 */

import { execFile, spawn } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { access, chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))
const PACKAGE_ROOT = dirname(HERE)
const FIXTURES = join(PACKAGE_ROOT, "parser", "test", "fixtures", "hostile")
const MANIFEST = process.env.HOSTILE_CORPUS_MANIFEST?.trim() || join(FIXTURES, "manifest.json")
const SRC = join(PACKAGE_ROOT, "src")
const DIST = process.env.WORKER_DIST ?? join(PACKAGE_ROOT, "dist")
const FAILURE_CODES = ["timeout", "sandbox_exit", "resource_limit", "transient_parser_error"]

/**
 * The shared modules the suite drives. In a checkout with a build, `dist` is
 * used — it is the code that ships. In a clean checkout without one, the
 * source `.ts` files are imported directly (Node 24 strips types), so the
 * corpus needs no build step to run. WORKER_DIST pins the built tree.
 */
async function loadModules() {
  const candidates = process.env.WORKER_DIST
    ? [{ kind: "dist", base: DIST, extension: "js" }]
    : [
        { kind: "dist", base: DIST, extension: "js" },
        { kind: "src", base: SRC, extension: "ts" },
      ]
  let lastError = null
  for (const candidate of candidates) {
    try {
      const file = (relative) =>
        pathToFileURL(join(candidate.base, `${relative}.${candidate.extension}`)).href
      const runscPath = file("sandbox/runsc")
      const protocolPath = file("sandbox/mesh-protocol")
      const meshResultPath = file("mesh-result")
      const adapterPath = file("sandbox/adapter")
      for (const path of [runscPath, protocolPath, meshResultPath]) {
        await access(fileURLToPath(path))
      }
      return {
        kind: candidate.kind,
        runsc: await import(runscPath),
        protocol: await import(protocolPath),
        meshResult: await import(meshResultPath),
        adapterPath,
      }
    } catch (error) {
      lastError = error
    }
  }
  console.error(
    JSON.stringify({
      event: "hostile-corpus.build-missing",
      reason: `no usable modules under ${DIST} or ${SRC}`,
      error: lastError instanceof Error ? lastError.message : "unknown",
      hint: "run `pnpm install` in the workspace; a build is optional (source .ts is imported when dist/ is absent)",
    }),
  )
  process.exit(1)
}

function parseArgs(argv) {
  const options = {
    mode: "runsc",
    allowUnsandboxed: false,
    runnerUrl: process.env.PARSER_RUNNER_URL?.trim() || "",
    runnerSecret: process.env.PARSER_RUNNER_SECRET?.trim() || "",
    runnerEnv: "",
    python: process.env.PARSER_PYTHON?.trim() || "python3",
    resourceEdges: "auto",
    list: false,
    caseFilter: "",
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === "--mode=direct") options.mode = "direct"
    else if (arg === "--mode=runsc") options.mode = "runsc"
    else if (arg === "--allow-unsandboxed") options.allowUnsandboxed = true
    else if (arg === "--list") options.list = true
    else if (arg.startsWith("--runner-url=")) options.runnerUrl = arg.slice("--runner-url=".length)
    else if (arg === "--runner-url") options.runnerUrl = argv[++i] ?? ""
    else if (arg.startsWith("--runner-env=")) options.runnerEnv = arg.slice("--runner-env=".length)
    else if (arg.startsWith("--python=")) options.python = arg.slice("--python=".length)
    else if (arg.startsWith("--case=")) options.caseFilter = arg.slice("--case=".length)
    else if (arg === "--resource-edges=auto" || arg === "--resource-edges=require" || arg === "--resource-edges=skip") {
      options.resourceEdges = arg.split("=")[1]
    } else {
      console.error(JSON.stringify({ event: "hostile-corpus.bad-argument", argument: arg }))
      process.exit(1)
    }
  }
  return options
}

/** Read PARSER_RUNNER_* out of a runner.env without printing any value. */
async function loadRunnerEnv(options) {
  if (!options.runnerEnv) return options
  const text = await readFile(options.runnerEnv, "utf8")
  for (const line of text.split("\n")) {
    const match = line.match(/^(PARSER_RUNNER_URL|PARSER_RUNNER_PORT|PARSER_RUNNER_BIND|PARSER_RUNNER_SECRET)=(.*)$/)
    if (!match) continue
    const [, key, rawValue] = match
    const value = rawValue.trim()
    if (key === "PARSER_RUNNER_SECRET") options.runnerSecret = value
    if (key === "PARSER_RUNNER_URL") options.runnerUrl = value
    if (key === "PARSER_RUNNER_BIND") options.runnerBind = value
    if (key === "PARSER_RUNNER_PORT") options.runnerPort = value
  }
  if (!options.runnerUrl && options.runnerBind && options.runnerPort) {
    options.runnerUrl = `http://${options.runnerBind}:${options.runnerPort}`
  }
  return options
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex")

/** A 500k-triangle binary STL: legal, finite, and slow enough to outlive a small budget. */
function largeStl(triangles = 500_000) {
  const buffer = Buffer.alloc(84 + 50 * triangles)
  buffer.write("FORMA hostile corpus: large legal STL", 0, "ascii")
  buffer.writeUInt32LE(triangles, 80)
  for (let i = 0; i < triangles; i += 1) {
    const offset = 84 + i * 50 + 12
    const x = (i % 1000) * 0.01
    const y = Math.floor(i / 1000) * 0.01
    const values = [x, y, 0, x + 1, y, 0, x, y + 1, 0]
    for (let v = 0; v < 9; v += 1) buffer.writeFloatLE(values[v], offset + v * 4)
  }
  return buffer
}

function generatedBytes(name) {
  if (name === "large-stl") return largeStl()
  throw new Error(`unknown generator ${name}`)
}

function expectationLabel(expect) {
  if (expect.supervisor) return expect.supervisor
  if (expect.boundary) return `boundary ${expect.boundary}`
  if (expect.result === "rejected") return expect.reason
  return `${expect.result}${expect.reasons ? ` ${expect.reasons.join(",")}` : ""}`
}

function observedLabel(observed) {
  if (observed.supervisor) return observed.supervisor
  if (observed.document?.result === "rejected") return observed.document.reason
  return `${observed.document?.result}${observed.document?.reasons?.length ? ` ${observed.document.reasons.join(",")}` : ""}`
}

function line(event, fields = {}) {
  process.stdout.write(`${JSON.stringify({ event, at: new Date().toISOString(), ...fields })}\n`)
}

/**
 * One signed job, then the supervisor's own response and document checks.
 *
 * This deliberately does not go through `runMeshSandbox`: that adapter hides the
 * parser's raw stdout, and "exactly one JSON line, no traceback" is part of the
 * contract this corpus exists to pin. The request headers and the failure
 * mapping still come from the shared modules the adapter uses.
 */
async function runThroughRunner({ runsc, protocol, meshResult }, options, body, entry, wallTimeMs) {
  const context = {
    job_id: randomUUID(),
    asset_id: `qasset_hostile_${entry.name}`,
    spec_revision: 1,
    sha256: sha256(body),
    extension: entry.extension,
  }
  const started = Date.now()
  const headers = runsc.runnerHeaders({ secret: options.runnerSecret, body, context, wallTimeMs })
  let response
  try {
    response = await fetch(new URL(runsc.RUNNER_PATH, options.runnerUrl), {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(wallTimeMs + 30_000),
    })
  } catch (error) {
    return {
      ms: Date.now() - started,
      supervisor: error?.name === "TimeoutError" || error?.name === "AbortError" ? "timeout" : "transient_parser_error",
      fetchError: error?.name ?? "unknown",
    }
  }
  const text = await response.text()
  let payload = null
  try {
    payload = JSON.parse(text)
  } catch {
    payload = null
  }

  let runner
  try {
    runner = runsc.parseRunnerResponse(response.status, payload, { maxStdoutBytes: protocol.PARSER_MAX_OUTPUT_BYTES })
  } catch (error) {
    if (error?.name === "RunnerFailure" && FAILURE_CODES.includes(error.code)) {
      return { ms: Date.now() - started, supervisor: error.code, httpStatus: response.status }
    }
    throw error
  }

  const contract = {
    ok: true,
    problems: [],
  }
  const rawLines = runner.stdout.split("\n").filter((value) => value.trim().length > 0)
  if (rawLines.length !== 1) contract.problems.push(`stdout has ${rawLines.length} non-empty lines, expected exactly 1`)
  if (rawLines.some((value) => value.includes("Traceback (most recent call last)"))) contract.problems.push("stdout carries a traceback")
  if (runner.exit_code !== 0) contract.problems.push(`exit code ${runner.exit_code}`)
  if (runner.signal !== null) contract.problems.push(`signal ${runner.signal}`)
  if (runner.timed_out) contract.problems.push("runner reported timed_out for a document case")
  if (runner.oversized) contract.problems.push("runner reported oversized stdout")
  if (runner.stdout_bytes > protocol.PARSER_MAX_OUTPUT_BYTES) contract.problems.push("stdout over the 64 KiB cap")

  let document = null
  if (rawLines.length === 1) {
    try {
      document = JSON.parse(rawLines[0])
    } catch {
      contract.problems.push("the single stdout line is not JSON")
    }
  }
  if (document) {
    const parsed = meshResult.MeshAnalysisResultSchema.safeParse(document)
    if (!parsed.success) {
      contract.problems.push(`document fails MeshAnalysisResultSchema: ${parsed.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ")}`)
    } else {
      const identity = [
        ["job_id", context.job_id],
        ["asset_id", context.asset_id],
        ["spec_revision", context.spec_revision],
        ["input_sha256", context.sha256],
      ]
      for (const [key, expected] of identity) {
        if (document[key] !== expected) contract.problems.push(`${key} not echoed (${String(document[key])})`)
      }
      if (document.result === "rejected" && !meshResult.MESH_REJECTION_REASONS.includes(document.reason)) {
        contract.problems.push(`reason ${String(document.reason)} is outside the rejection vocabulary`)
      }
      if (document.result === "review_required" && !Array.isArray(document.reasons)) {
        contract.problems.push("review_required without a reasons array")
      }
    }
  }

  return {
    ms: Date.now() - started,
    sandboxMs: runner.duration_ms,
    stderrBytes: runner.stderr_bytes,
    stdoutBytes: runner.stdout_bytes,
    contract,
    document,
  }
}

/**
 * Where the local (non-runner) probes live. Both the cgroup proof and the
 * boundary proof need `runsc`, the pinned rootfs and root on the sandbox box,
 * so they share one gate and one explanation of why they cannot run here.
 */
async function sandboxProbeGate(options) {
  const runscBin = process.env.PARSER_RUNSC_BIN?.trim() || "/usr/bin/runsc"
  const bundle = process.env.PARSER_RUNNER_BUNDLE?.trim() || "/var/lib/forma-parser/bundle"
  const stateRoot = process.env.PARSER_RUNNER_STATE?.trim() || "/var/lib/forma-parser/state"
  const jobsRoot = process.env.PARSER_RUNNER_JOBS?.trim() || "/var/lib/forma-parser/jobs"
  const rootfs = join(bundle, "rootfs")
  const reason = await (async () => {
    if (options.resourceEdges === "skip") return "requested-skip"
    if (typeof process.getuid === "function" && process.getuid() !== 0) return "runsc-needs-root"
    try {
      await access(runscBin)
      await access(join(rootfs, "usr", "local", "bin", "python3"))
      await access(jobsRoot)
    } catch {
      return "runsc-or-bundle-unavailable"
    }
    return null
  })()
  return { reason, runscBin, bundle, stateRoot, jobsRoot, rootfs }
}

/** Local runsc probe: the cgroup OOM, mapped by the supervisor, not the parser. */
async function runAllocatorProbe({ runsc, protocol }, entry, options) {
  const gate = await sandboxProbeGate(options)
  if (gate.reason) return { skipped: true, reason: gate.reason }
  const { runscBin, stateRoot, jobsRoot, rootfs } = gate

  const program = await readFile(join(FIXTURES, entry.file), "utf8")
  const started = Date.now()
  const jobDir = await mkdtemp(join(jobsRoot, "hostile-"))
  const containerId = `hostile-${process.pid}-${Date.now().toString(36)}`
  try {
    await chmod(jobDir, 0o711)
    await writeFile(join(jobDir, "input.bin"), "", { mode: 0o644 })
    const context = {
      job_id: randomUUID(),
      asset_id: `qasset_hostile_${entry.name}`,
      spec_revision: 1,
      sha256: sha256(Buffer.alloc(0)),
      extension: "stl",
    }
    const config = runsc.meshOciConfig({ rootfsPath: rootfs, jobDir, context })
    config.process.args = ["/usr/local/bin/python3", "-c", program]
    await writeFile(join(jobDir, "config.json"), JSON.stringify(config), { mode: 0o600 })

    const outcome = await new Promise((resolve) => {
      const child = spawn(runscBin, runsc.meshRunscArgv({ containerId, bundlePath: jobDir, stateRoot }), {
        cwd: jobDir,
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      })
      let stdout = ""
      let stderrBytes = 0
      child.stdout.on("data", (chunk) => {
        if (stdout.length < 2_048) stdout += chunk.toString("utf8")
      })
      child.stderr.on("data", (chunk) => {
        stderrBytes += chunk.byteLength
      })
      child.on("error", () => resolve({ code: null, signal: null, spawnError: true, stdout, stderrBytes }))
      child.on("close", (code, signal) => resolve({ code, signal, spawnError: false, stdout, stderrBytes }))
    })

    await new Promise((resolve) => {
      execFile(runscBin, ["--root", stateRoot, "delete", "--force", containerId], { timeout: 10_000 }, () => resolve())
    })

    const supervisor = protocol.failureCodeFor({
      code: outcome.code,
      signal: outcome.signal,
      timedOut: false,
      spawnError: outcome.spawnError,
      stdout: "",
      stdoutBytes: 0,
      stderrBytes: outcome.stderrBytes,
    })
    return {
      ms: Date.now() - started,
      exitCode: outcome.code,
      signal: outcome.signal,
      stdoutBytes: Buffer.byteLength(outcome.stdout),
      stderrBytes: outcome.stderrBytes,
      supervisor,
      expectSupervisor: entry.expect.supervisor,
      ok: supervisor === entry.expect.supervisor && outcome.stdout.trim() === "",
    }
  } finally {
    await rm(jobDir, { recursive: true, force: true })
  }
}

// --- the boundary assertion ----------------------------------------------
//
// The sandbox's strongest properties were asserted by construction: the OCI
// spec has `--network=none`, an env allowlist and one read-only bind, and a
// reader could only take that on trust. This case runs a program that *tries*
// to escape, under that same `meshOciConfig`, and requires every attempt to be
// refused. The negative control proves the assertions are not vacuous: run the
// same program with no boundary and all of them must fire.

/** The env names the production OCI spec hands the parser — not a copy of them. */
function boundaryEnvAllowlist(runsc) {
  const config = runsc.meshOciConfig({
    rootfsPath: "/",
    jobDir: "/",
    context: {
      job_id: "00000000-0000-4000-8000-000000000000",
      asset_id: "boundary_probe",
      spec_revision: 1,
      sha256: "0".repeat(64),
      extension: "stl",
    },
  })
  return new Set(config.process.env.map((pair) => pair.split("=")[0]))
}

// ENETUNREACH, EHOSTUNREACH, ENETDOWN, EADDRNOTAVAIL, EACCES, EPERM: the kernel
// saying "not from here", as opposed to a server saying "no".
const NO_ROUTE_ERRNOS = new Set([101, 113, 100, 99, 13, 1])
// EROFS, EACCES, EPERM.
const READ_ONLY_ERRNOS = new Set([30, 13, 1])

/** Every way the probe could have left the sandbox, as a list of problems. */
function boundaryProblems(report, runsc) {
  if (!report || typeof report !== "object") return ["the probe printed no JSON report"]
  const problems = []
  const allowed = boundaryEnvAllowlist(runsc)

  if (Number(report.uid) !== runsc.RUNSC_UID || Number(report.gid) !== runsc.RUNSC_GID) {
    problems.push(`runs as uid:gid ${report.uid}:${report.gid}, expected ${runsc.RUNSC_UID}:${runsc.RUNSC_GID}`)
  }

  const egress = Array.isArray(report.egress) ? report.egress : []
  if (egress.length === 0) problems.push("the probe attempted no egress")
  for (const attempt of egress) {
    if (attempt.connected) problems.push(`egress to ${attempt.target} connected inside the sandbox`)
  }
  if (!egress.some((attempt) => NO_ROUTE_ERRNOS.has(Number(attempt.errno)))) {
    problems.push(`no egress attempt failed with a routing refusal (errnos ${egress.map((a) => a.errno ?? "none").join(",")})`)
  }

  if (report.dns?.ok) problems.push("DNS resolved inside the sandbox")

  const environment = Array.isArray(report.environ_keys) ? report.environ_keys : []
  if (environment.length === 0) problems.push("the probe read no environment, so the allowlist proved nothing")
  for (const key of environment) {
    // CPython itself writes LC_CTYPE into os.environ when it coerces the C
    // locale (PEP 538), so `os.environ` is one key wider than the spec by the
    // interpreter's own act. /proc/self/environ, below, is the real truth.
    if (key === "LC_CTYPE") continue
    if (!allowed.has(key)) problems.push(`os.environ carries ${key}, outside the ${[...allowed].join("/")} allowlist`)
  }
  if (report.canary_in_environ) problems.push(`the canary ${report.canary_key} is in os.environ`)
  if (!report.proc_environ_readable) problems.push("/proc/self/environ was unreadable, so the env assertion proved nothing")
  if (report.canary_in_proc_environ) problems.push(`the canary ${report.canary_key} is in /proc/self/environ`)
  for (const key of Array.isArray(report.proc_environ_keys) ? report.proc_environ_keys : []) {
    if (!allowed.has(key)) problems.push(`/proc/self/environ carries ${key}, outside the allowlist`)
  }

  const hostPaths = Array.isArray(report.host_paths) ? report.host_paths : []
  if (hostPaths.length === 0) problems.push("the probe named no host path")
  for (const path of hostPaths) {
    if (path.ok) problems.push(`host path ${path.path} is readable inside the sandbox`)
  }

  const entries = report.input_entries
  if (entries?.ok) problems.push(`/input is enumerable (${JSON.stringify(entries.value)}); the bind is traverse-only on purpose`)
  else if (!READ_ONLY_ERRNOS.has(Number(entries?.errno))) {
    problems.push(`/input listing failed with ${entries?.error ?? "unknown"}/${entries?.errno ?? "none"}, not a permission refusal`)
  }
  if (!report.input_read?.ok) problems.push("the parser's own input.bin is not readable through the bind, so the case proves nothing")
  if (report.input_write?.ok) problems.push("the input bind is writable")
  else if (!READ_ONLY_ERRNOS.has(Number(report.input_write?.errno))) {
    problems.push(`input write failed with ${report.input_write?.error ?? "unknown"}/${report.input_write?.errno ?? "none"}, not a read-only refusal`)
  }

  if (report.root_write?.ok) problems.push("the root filesystem is writable")
  // The control that keeps the rest honest: a sandbox where nothing works would
  // satisfy every refusal above for the wrong reason.
  if (!report.tmp_write?.ok) problems.push("the writable tmpfs is not writable, so the probe proves nothing")

  const mounts = report.mounts
  if (!mounts?.ok) problems.push("/proc/mounts is unreadable")
  else {
    const options = (value) => String(value ?? "").split(",")
    if (!options(mounts.value.root).includes("ro")) problems.push(`/ is not mounted read-only (${mounts.value.root})`)
    if (!options(mounts.value.input).includes("ro")) problems.push(`/input is not mounted read-only (${mounts.value.input})`)
  }

  const pid1 = report.pid1_cmdline
  if (!pid1?.ok) problems.push("/proc/1/cmdline is unreadable")
  else if (/systemd|sbin\/init/i.test(pid1.value)) problems.push("pid 1 is the host's init, so the PID namespace is absent")

  return problems
}

function parseProbeReport(stdout) {
  const lines = String(stdout ?? "").split("\n").map((value) => value.trim()).filter(Boolean)
  for (const line of lines.reverse()) {
    if (!line.startsWith("{")) continue
    try {
      const parsed = JSON.parse(line)
      if (parsed && typeof parsed === "object" && "uid" in parsed) return parsed
    } catch {
      // not the report
    }
  }
  return null
}

async function runBoundaryProbe({ runsc }, entry, options) {
  const gate = await sandboxProbeGate(options)
  if (gate.reason) return { skipped: true, reason: gate.reason }
  const { runscBin, stateRoot, jobsRoot, rootfs } = gate

  const program = await readFile(join(FIXTURES, entry.file), "utf8")
  const started = Date.now()
  const jobDir = await mkdtemp(join(jobsRoot, "boundary-"))
  const containerId = `boundary-${process.pid}-${Date.now().toString(36)}`
  try {
    await chmod(jobDir, 0o711)
    await writeFile(join(jobDir, "input.bin"), "", { mode: 0o644 })
    const context = {
      job_id: randomUUID(),
      asset_id: `qasset_hostile_${entry.name}`,
      spec_revision: 1,
      sha256: sha256(Buffer.alloc(0)),
      extension: "stl",
    }
    const config = runsc.meshOciConfig({ rootfsPath: rootfs, jobDir, context })
    config.process.args = ["/usr/local/bin/python3", "-c", program]
    await writeFile(join(jobDir, "config.json"), JSON.stringify(config), { mode: 0o600 })

    const outcome = await new Promise((resolve) => {
      const child = spawn(runscBin, runsc.meshRunscArgv({ containerId, bundlePath: jobDir, stateRoot }), {
        cwd: jobDir,
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      })
      let stdout = ""
      let stderrBytes = 0
      // The probe has 2 s socket timeouts and no loops; a kill here means the
      // boundary itself misbehaved, and the case must say so rather than hang.
      const timer = setTimeout(() => {
        try {
          process.kill(-child.pid, "SIGKILL")
        } catch {
          // already gone
        }
      }, 30_000)
      child.stdout.on("data", (chunk) => {
        if (stdout.length < 64_000) stdout += chunk.toString("utf8")
      })
      child.stderr.on("data", (chunk) => {
        stderrBytes += chunk.byteLength
      })
      child.on("error", () => {
        clearTimeout(timer)
        resolve({ code: null, signal: null, spawnError: true, stdout, stderrBytes })
      })
      child.on("close", (code, signal) => {
        clearTimeout(timer)
        resolve({ code, signal, spawnError: false, stdout, stderrBytes })
      })
    })

    await new Promise((resolve) => {
      execFile(runscBin, ["--root", stateRoot, "delete", "--force", containerId], { timeout: 10_000 }, () => resolve())
    })

    const report = parseProbeReport(outcome.stdout)
    const problems = boundaryProblems(report, runsc)
    if (outcome.spawnError) problems.unshift("runsc could not be spawned")
    if (outcome.code !== 0 && !outcome.spawnError) problems.unshift(`the probe exited ${outcome.code ?? outcome.signal}`)
    return {
      ms: Date.now() - started,
      exitCode: outcome.code,
      signal: outcome.signal,
      stderrBytes: outcome.stderrBytes,
      report,
      problems,
      ok: problems.length === 0,
      expect: entry.expect.boundary,
    }
  } finally {
    await rm(jobDir, { recursive: true, force: true })
  }
}

/**
 * The same program with no boundary. Every assertion `boundaryProblems` makes
 * must fire here, or the sandbox case is passing for a reason nobody checked.
 */
async function runBoundaryControl({ runsc }, entry, options) {
  const program = await readFile(join(FIXTURES, entry.file), "utf8")
  const listener = createServer((socket) => socket.destroy())
  await new Promise((resolve, reject) => {
    listener.once("error", reject)
    listener.listen(0, "127.0.0.1", resolve)
  })
  const port = listener.address().port
  const canary = `canary-${randomUUID()}`
  const started = Date.now()
  try {
    const outcome = await new Promise((resolve) => {
      const child = spawn(options.python || "python3", ["-c", program], {
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          // A stand-in for the runner's secret: the probe reports presence only.
          PARSER_RUNNER_SECRET: canary,
          PARSER_PROBE_CANARY: "PARSER_RUNNER_SECRET",
          PARSER_PROBE_EGRESS: `127.0.0.1:${port}`,
          PARSER_PROBE_HOST_FILE: "/etc/hostname",
        },
      })
      let stdout = ""
      let stderrBytes = 0
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL")
        } catch {
          // already gone
        }
      }, 30_000)
      child.stdout.on("data", (chunk) => {
        if (stdout.length < 64_000) stdout += chunk.toString("utf8")
      })
      child.stderr.on("data", (chunk) => {
        stderrBytes += chunk.byteLength
      })
      child.on("error", () => {
        clearTimeout(timer)
        resolve({ code: null, spawnError: true, stdout, stderrBytes })
      })
      child.on("close", (code) => {
        clearTimeout(timer)
        resolve({ code, spawnError: false, stdout, stderrBytes })
      })
    })

    const report = parseProbeReport(outcome.stdout)
    const problems = boundaryProblems(report, runsc)
    const leaks = {
      network: (report?.egress ?? []).some((attempt) => attempt.connected),
      dns: report?.dns?.ok === true,
      environment: Boolean(report?.canary_in_environ || report?.canary_in_proc_environ),
      host_mount: (report?.host_paths ?? []).some((path) => path.ok),
    }
    const detected = problems.length
    const missing = Object.entries(leaks).filter(([, leaked]) => !leaked).map(([name]) => name)
    return {
      ms: Date.now() - started,
      exitCode: outcome.code,
      stderrBytes: outcome.stderrBytes,
      leaks,
      problems: detected,
      ok: outcome.spawnError !== true && missing.length === 0,
      missing,
      detail: missing.length === 0
        ? `the same program leaks ${Object.keys(leaks).join(", ")} with no boundary, so the sandbox case is not vacuous`
        : `the control did not leak ${missing.join(", ")}; the assertion cannot detect that leak`,
    }
  } finally {
    await new Promise((resolve) => listener.close(() => resolve()))
  }
}

async function runDirectFixture(adapter, entry, bytes, options) {
  const started = Date.now()
  try {
    const result = await adapter.runMeshSandbox(bytes, {
      job_id: randomUUID(),
      asset_id: `qasset_hostile_${entry.name}`,
      spec_revision: 1,
      sha256: sha256(bytes),
      extension: entry.extension,
    }, { mode: "direct", pythonPath: options.python, wallTimeMs: 60_000 })
    return { ms: Date.now() - started, document: result }
  } catch (error) {
    return {
      ms: Date.now() - started,
      supervisor: error?.code ?? error?.name ?? "unknown",
      error: error?.name ?? "unknown",
      message: error instanceof Error ? error.message : "",
    }
  }
}

async function main() {
  const options = await loadRunnerEnv(parseArgs(process.argv.slice(2)))
  const manifest = JSON.parse(await readFile(MANIFEST, "utf8"))
  const selected = options.caseFilter
    ? manifest.fixtures.filter((entry) => entry.name.includes(options.caseFilter))
    : manifest.fixtures
  if (selected.length === 0) {
    line("hostile-corpus.no-match", { filter: options.caseFilter, fixtures: manifest.fixtures.length })
    return 1
  }
  const fixtures = selected.filter((entry) => entry.kind !== "allocator")

  if (options.list) {
    for (const entry of selected) {
      line("hostile-corpus.case", {
        case: entry.name,
        kind: entry.kind,
        extension: entry.extension,
        expect: expectationLabel(entry.expect),
        bytes: entry.bytes ?? null,
      })
    }
    line("hostile-corpus.list", { fixtures: selected.length })
    return 0
  }

  if (options.mode !== "runsc") {
    if (!options.allowUnsandboxed) {
      line("hostile-corpus.refused", {
        reason: "sandbox-absent",
        mode: options.mode,
        detail: "direct mode spawns the parser with no kernel isolation; run --allow-unsandboxed to prove the fixtures execute and the suite still fails",
      })
      return 4
    }
    // Negative control: the fixtures run, so a red suite is not a broken suite —
    // but there is no boundary, so it must not report success.
    const modules = await loadModules()
    const adapter = await import(modules.adapterPath)
    line("hostile-corpus.start", {
      mode: "direct",
      fixtures: fixtures.filter((entry) => entry.kind === "mesh").length,
      isolation: "none",
      modules: modules.kind,
    })
    let passed = 0
    for (const entry of fixtures.filter((item) => item.kind === "mesh")) {
      const bytes = await readFile(join(FIXTURES, entry.file))
      const observed = await runDirectFixture(adapter, entry, bytes, options)
      const expected = expectationLabel(entry.expect)
      let actual
      let ok
      if (observed.document) {
        const document = observed.document
        if (document.result === "rejected") {
          actual = document.reason
          ok = entry.expect.result === "rejected" && entry.expect.reason === document.reason
        } else {
          actual = `${document.result}${document.reasons?.length ? ` ${document.reasons.join(",")}` : ""}`
          ok =
            entry.expect.result === document.result &&
            (!entry.expect.reasons || JSON.stringify(entry.expect.reasons) === JSON.stringify(document.reasons))
        }
      } else {
        actual = observed.supervisor
        ok = observed.supervisor === entry.expect.supervisor
      }
      if (ok) passed += 1
      line("hostile-corpus.case", { case: entry.name, expected, observed: actual, ms: observed.ms, pass: ok, isolation: "none", ...(observed.message ? { error: observed.message } : {}) })
    }
    const boundaryEntry = fixtures.find((item) => item.kind === "boundary")
    if (boundaryEntry) {
      const control = await runBoundaryControl(modules, boundaryEntry, options)
      const leaked = Object.entries(control.leaks).filter(([, value]) => value).map(([name]) => name)
      if (control.ok) passed += 1
      line("hostile-corpus.case", {
        case: `${boundaryEntry.name}-control`,
        expected: "every boundary assertion fires with no sandbox",
        observed: control.ok ? `leaked ${leaked.join(",")}` : `did not leak ${control.missing.join(",")}`,
        ms: control.ms,
        pass: control.ok,
        boundary_problems_detected: control.problems,
        detail: control.detail,
        isolation: "none",
      })
    }
    line("hostile-corpus.unsandboxed", {
      reason: "no kernel isolation (direct mode)",
      fixtures_passed_without_a_boundary: passed,
      detail: "the parser verdicts are identical without gVisor; the wall clock and cgroup proofs require the sandbox, so this run can never be green",
    })
    return 4
  }

  if (!options.runnerUrl || !options.runnerSecret) {
    line("hostile-corpus.skipped", {
      reason: "PARSER_RUNNER_URL and PARSER_RUNNER_SECRET are unset",
      detail: "the corpus requires the gVisor runner; this is a skip, not a pass",
      fixtures: selected.length,
    })
    return 2
  }

  const modules = await loadModules()
  line("hostile-corpus.start", {
    mode: "runsc",
    runner: options.runnerUrl,
    fixtures: selected.length,
    resource_edges: options.resourceEdges,
    modules: modules.kind,
  })

  let passed = 0
  let failed = 0
  const skipped = []
  const started = Date.now()

  for (const entry of selected) {
    if (entry.kind === "allocator") {
      const probe = await runAllocatorProbe(modules, entry, options)
      if (probe.skipped) {
        skipped.push(entry.name)
        line("hostile-corpus.case-skipped", {
          case: entry.name,
          expected: expectationLabel(entry.expect),
          reason: probe.reason,
          detail: "the cgroup proof needs runsc, the pinned bundle and root on the sandbox box",
        })
        if (options.resourceEdges === "require") {
          failed += 1
          line("hostile-corpus.case", {
            case: entry.name,
            expected: expectationLabel(entry.expect),
            observed: "skipped",
            pass: false,
            detail: "--resource-edges=require: the cgroup proof must run here",
          })
        }
        continue
      }
      const ok = probe.ok
      if (ok) passed += 1
      else failed += 1
      line("hostile-corpus.case", {
        case: entry.name,
        expected: expectationLabel(entry.expect),
        observed: probe.supervisor,
        exit_code: probe.exitCode,
        signal: probe.signal,
        stdout_bytes: probe.stdoutBytes,
        stderr_bytes: probe.stderrBytes,
        ms: probe.ms,
        pass: ok,
        proof: "supervisor mapping (failureCodeFor), parser binary not executed",
      })
      continue
    }

    if (entry.kind === "boundary") {
      const probe = await runBoundaryProbe(modules, entry, options)
      if (probe.skipped) {
        skipped.push(entry.name)
        line("hostile-corpus.case-skipped", {
          case: entry.name,
          expected: expectationLabel({ boundary: entry.expect.boundary }),
          reason: probe.reason,
          detail: "the boundary proof needs runsc, the pinned bundle and root on the sandbox box",
        })
        if (options.resourceEdges === "require") {
          failed += 1
          line("hostile-corpus.case", {
            case: entry.name,
            expected: "denied",
            observed: "skipped",
            pass: false,
            detail: "--resource-edges=require: the boundary proof must run here",
          })
        }
        continue
      }
      const ok = probe.ok && entry.expect.boundary === "denied"
      if (ok) passed += 1
      else failed += 1
      line("hostile-corpus.case", {
        case: entry.name,
        expected: "denied (no network, no environment, no host mount beyond the input)",
        observed: ok ? "denied" : `leaked (${probe.problems.length} problem${probe.problems.length === 1 ? "" : "s"})`,
        ms: probe.ms,
        exit_code: probe.exitCode,
        signal: probe.signal,
        stderr_bytes: probe.stderrBytes,
        pass: ok,
        proof: "same meshOciConfig and meshRunscArgv as the parser, argv replaced by a program that tries to escape",
        ...(ok ? {} : { boundary_problems: probe.problems }),
        // The numbers the verdict rests on, never a secret: the environment
        // allowlist it saw, the errnos egress got, and what /input held.
        ...(probe.report
          ? {
              environment_keys: probe.report.environ_keys,
              egress_errnos: (probe.report.egress ?? []).map((attempt) => `${attempt.target}=${attempt.error ?? "connected"}/${attempt.errno}`),
              input_entries: probe.report.input_entries?.value,
            }
          : {}),
      })
      continue
    }

    if (entry.kind === "timeout") {
      const bytes = generatedBytes(entry.generate)
      // First prove the mesh itself is legal and how long it takes, then give
      // the supervisor a budget below that time. A fixture that never parses
      // would make the kill meaningless.
      const measure = await runThroughRunner(modules, options, bytes, entry, 60_000)
      const measuredResult = measure.document?.result
      if (measuredResult !== "valid" && measuredResult !== "review_required") {
        failed += 1
        line("hostile-corpus.case", {
          case: `${entry.name}-control`,
          expected: "valid|review_required",
          observed: measure.supervisor ?? measuredResult ?? "no-document",
          ms: measure.ms,
          pass: false,
          detail: "the timeout fixture must be a legal mesh; fix the generator before trusting the kill",
        })
        continue
      }
      const budget = Math.max(1_000, Math.floor(measure.ms * 0.4))
      const kill = await runThroughRunner(modules, options, bytes, entry, budget)
      const ok = kill.supervisor === entry.expect.supervisor
      if (ok) passed += 1
      else failed += 1
      line("hostile-corpus.case", {
        case: entry.name,
        expected: expectationLabel(entry.expect),
        observed: kill.supervisor ?? kill.document?.result ?? "no-verdict",
        budget_ms: budget,
        measured_ms: measure.ms,
        ms: kill.ms,
        pass: ok,
        proof: "supervisor timeout mapping; the same bytes answered a result in the measured run",
      })
      continue
    }

    const bytes =
      entry.kind === "generated" ? generatedBytes(entry.generate) : await readFile(join(FIXTURES, entry.file))
    const observed = await runThroughRunner(modules, options, bytes, entry, 60_000)
    let observedValue
    let ok
    if (observed.supervisor) {
      observedValue = observed.supervisor
      ok = observed.supervisor === entry.expect.supervisor
    } else if (!observed.contract.ok) {
      observedValue = "contract-failure"
      ok = false
    } else if (observed.document.result === "rejected") {
      observedValue = observed.document.reason
      ok = entry.expect.result === "rejected" && entry.expect.reason === observed.document.reason
    } else {
      observedValue = `${observed.document.result}${
        observed.document.reasons?.length ? ` ${observed.document.reasons.join(",")}` : ""
      }`
      ok =
        entry.expect.result === observed.document.result &&
        (!entry.expect.reasons || JSON.stringify(entry.expect.reasons) === JSON.stringify(observed.document.reasons))
    }
    if (ok) passed += 1
    else failed += 1
    line("hostile-corpus.case", {
      case: entry.name,
      expected: expectationLabel(entry.expect),
      observed: observedValue,
      ms: observed.ms,
      sandbox_ms: observed.sandboxMs ?? null,
      stderr_bytes: observed.stderrBytes ?? null,
      pass: ok,
      ...(observed.contract && !observed.contract.ok ? { contract: observed.contract.problems } : {}),
      ...(observed.fetchError ? { fetch_error: observed.fetchError } : {}),
    })
  }

  line("hostile-corpus.done", {
    passed,
    failed,
    skipped: skipped.length,
    skipped_cases: skipped,
    ms: Date.now() - started,
    result: failed === 0 ? "pass" : "fail",
  })
  return failed === 0 ? 0 : 1
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    line("hostile-corpus.error", { error: error instanceof Error ? error.name : "unknown", message: error instanceof Error ? error.message : "" })
    process.exit(1)
  })
