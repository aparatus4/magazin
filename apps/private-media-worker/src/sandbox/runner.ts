/**
 * FORMA mesh parser runner — the host-level half of the gVisor boundary.
 *
 * Runs on the sandbox box only. It owns exactly one privileged operation: for
 * each authenticated job, write the bytes to a private directory, assemble an
 * OCI bundle from the pinned rootfs, and run `runsc` with no network, 1.5 GiB,
 * 2 cores, 64 PIDs and a 60 s wall clock. It holds no storage, database, queue
 * or mail credential — only the HMAC secret that authenticates its
 * private-network channel.
 *
 * The argv and the OCI spec come from `src/sandbox/runsc.ts`, the same module
 * the worker's unit tests exercise, so what is tested is what runs.
 */

import { execFile, spawn } from "node:child_process"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { createHash, randomBytes } from "node:crypto"
import { mkdir, access, chmod, mkdtemp, readFile, rm, statfs, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import {
  PARSER_MAX_OUTPUT_BYTES,
  PARSER_WALL_TIME_MS,
  parseParserDocument,
  tetrahedronStl,
  type MeshSandboxContext,
} from "./mesh-protocol.ts"
import {
  RUNNER_HEALTH_PATH,
  RUNNER_PATH,
  RUNNER_PROTOCOL_VERSION,
  RUNSC_BIN,
  RUNSC_DEFAULT_BUNDLE,
  RUNSC_DEFAULT_STATE_ROOT,
  RUNSC_INPUT_NAME,
  RUNSC_ROOTFS_DIR,
  meshOciConfig,
  meshRunscArgv,
  verifyRunnerRequest,
} from "./runsc.ts"

export type RunnerEnv = {
  bind: string
  port: number
  secret: string
  bundle: string
  stateRoot: string
  jobsRoot: string
  wallTimeMs: number
  maxBodyBytes: number
  concurrency: number
  runscBin: string
}

const MAX_INPUT_BYTES = 25 * 1024 * 1024
const REPLAY_WINDOW_MS = 120_000
const HEALTH_PROBE_TIMEOUT_MS = 30_000

function log(event: string, fields: Record<string, unknown> = {}): void {
  // One JSON line, and never a secret, an input byte or the parser's stderr.
  process.stdout.write(`${JSON.stringify({ event, at: new Date().toISOString(), ...fields })}\n`)
}

function readEnv(source: Record<string, string | undefined> = process.env): RunnerEnv {
  const required = (name: string): string => {
    const value = source[name]?.trim()
    if (!value) throw new Error(`missing ${name}`)
    return value
  }
  const integer = (name: string, fallback: number, min: number, max: number): number => {
    const raw = source[name]?.trim()
    if (!raw) return fallback
    const value = Number(raw)
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new Error(`${name} must be an integer in ${min}..${max}`)
    }
    return value
  }

  const secret = required("PARSER_RUNNER_SECRET")
  if (secret.length < 32) throw new Error("PARSER_RUNNER_SECRET must be at least 32 characters")
  return {
    bind: source.PARSER_RUNNER_BIND?.trim() || "10.0.0.3",
    port: integer("PARSER_RUNNER_PORT", 8787, 1, 65_535),
    secret,
    bundle: source.PARSER_RUNNER_BUNDLE?.trim() || RUNSC_DEFAULT_BUNDLE,
    stateRoot: source.PARSER_RUNNER_STATE?.trim() || RUNSC_DEFAULT_STATE_ROOT,
    jobsRoot: source.PARSER_RUNNER_JOBS?.trim() || "/var/lib/forma-parser/jobs",
    wallTimeMs: integer("PARSER_RUNNER_WALL_MS", PARSER_WALL_TIME_MS + 5_000, 1_000, 120_000),
    maxBodyBytes: integer("PARSER_RUNNER_MAX_BODY", MAX_INPUT_BYTES, 1, MAX_INPUT_BYTES),
    concurrency: integer("PARSER_RUNNER_CONCURRENCY", 1, 1, 4),
    runscBin: source.PARSER_RUNSC_BIN?.trim() || RUNSC_BIN,
  }
}

export type JobOutcome = {
  version: number
  exit_code: number | null
  signal: string | null
  timed_out: boolean
  stdout: string
  stdout_bytes: number
  stderr_bytes: number
  oversized: boolean
  duration_ms: number
  container_id: string
}

function commandEnv(): Record<string, string> {
  return {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: "/tmp",
    LANG: "C",
  }
}

async function runscVersion(bin: string): Promise<string> {
  return await new Promise((resolve, reject) => {
    execFile(bin, ["--version"], { timeout: 10_000, env: commandEnv() }, (error, stdout) => {
      if (error) reject(error)
      else resolve(stdout.trim().split("\n")[0] ?? "")
    })
  })
}

/** Kill the sandbox and the front-end; every step is best-effort. */
async function destroySandbox(bin: string, stateRoot: string, containerId: string, pid?: number): Promise<void> {
  const run = (args: string[]) =>
    new Promise<void>((resolve) => {
      execFile(bin, ["--root", stateRoot, ...args], { timeout: 10_000, env: commandEnv() }, () => resolve())
    })
  await run(["kill", "--all", containerId, "KILL"])
  await run(["delete", "--force", containerId])
  if (pid) {
    try {
      process.kill(-pid, "SIGKILL")
    } catch {
      // already gone
    }
    try {
      process.kill(pid, "SIGKILL")
    } catch {
      // already gone
    }
  }
}

async function runJob(
  env: RunnerEnv,
  input: Uint8Array,
  context: MeshSandboxContext,
  wallTimeMs: number,
): Promise<JobOutcome> {
  const started = Date.now()
  const containerId = `fm-${started.toString(36)}-${randomBytes(4).toString("hex")}`
  const jobDir = await mkdtemp(join(env.jobsRoot, "job-"))
  // 0711 lets the sandbox's UID traverse to the input without listing the dir.
  await chmod(jobDir, 0o711)
  await writeFile(join(jobDir, RUNSC_INPUT_NAME), input, { mode: 0o644, flag: "wx" })
  const config = meshOciConfig({
    rootfsPath: join(env.bundle, RUNSC_ROOTFS_DIR),
    jobDir,
    context,
  })
  await writeFile(join(jobDir, "config.json"), JSON.stringify(config), { mode: 0o600 })
  const argv = meshRunscArgv({ containerId, bundlePath: jobDir, stateRoot: env.stateRoot })

  return await new Promise<JobOutcome>((resolve) => {
    let settled = false
    let timedOut = false
    let stdoutBytes = 0
    let stderrBytes = 0
    let oversized = false
    const stdoutChunks: Buffer[] = []

    const child = spawn(env.runscBin, argv, {
      cwd: jobDir,
      env: commandEnv(),
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    })

    const finish = async (code: number | null, signal: NodeJS.Signals | null, spawnError = false) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (timedOut || spawnError) {
        await destroySandbox(env.runscBin, env.stateRoot, containerId, child.pid)
      }
      await rm(jobDir, { recursive: true, force: true })
      resolve({
        version: RUNNER_PROTOCOL_VERSION,
        exit_code: code,
        signal,
        timed_out: timedOut,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stdout_bytes: stdoutBytes,
        stderr_bytes: stderrBytes,
        oversized,
        duration_ms: Date.now() - started,
        container_id: containerId,
      })
    }

    const timer = setTimeout(() => {
      timedOut = true
      void destroySandbox(env.runscBin, env.stateRoot, containerId, child.pid).finally(() => {
        if (!settled) {
          // The close event may not arrive after a group kill; settle here.
          setTimeout(() => {
            if (!settled) void finish(null, "SIGKILL")
          }, 2_000)
        }
      })
    }, wallTimeMs)

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.byteLength
      if (stdoutBytes > PARSER_MAX_OUTPUT_BYTES) {
        oversized = true
        void destroySandbox(env.runscBin, env.stateRoot, containerId, child.pid)
        return
      }
      stdoutChunks.push(chunk)
    })
    child.stderr.on("data", (chunk: Buffer) => {
      stderrBytes += chunk.byteLength
    })
    child.on("error", () => {
      void finish(null, null, true)
    })
    child.on("close", (code, signal) => {
      void finish(code, signal)
    })
  })
}

type RunnerState = {
  env: RunnerEnv
  runscVersion: string
  parserVersion: string
  bundleDigest: string | null
  probeOk: boolean
  probeMs: number
  probeError: string | null
  active: number
  seenNonces: Map<string, number>
}

async function probe(state: RunnerState): Promise<void> {
  const started = Date.now()
  const input = tetrahedronStl()
  const context: MeshSandboxContext = {
    job_id: "6f1a1c0e-5c3b-4b8f-9a6f-2f6a1b0c9d8e",
    asset_id: "qasset_runner_probe",
    spec_revision: 1,
    sha256: createHash("sha256").update(input).digest("hex"),
    extension: "stl",
  }
  try {
    const outcome = await runJob(state.env, input, context, HEALTH_PROBE_TIMEOUT_MS)
    state.probeMs = Date.now() - started
    if (outcome.timed_out || outcome.exit_code !== 0 || outcome.signal !== null) {
      state.probeOk = false
      state.probeError = outcome.timed_out ? "timeout" : `exit_${outcome.exit_code ?? "signal"}`
      return
    }
    const document = parseParserDocument(outcome.stdout) as Record<string, unknown> | null
    if (!document || document.result === "rejected" || document.triangle_count !== 4) {
      state.probeOk = false
      state.probeError = "unexpected_document"
      return
    }
    state.parserVersion = String(document.parser_version ?? "unknown")
    state.probeOk = true
    state.probeError = null
  } catch (error) {
    state.probeMs = Date.now() - started
    state.probeOk = false
    state.probeError = error instanceof Error ? error.message : "probe_failed"
  }
}

async function readBody(req: IncomingMessage, limit: number): Promise<{ ok: true; body: Buffer } | { ok: false; reason: string }> {
  return await new Promise((resolve) => {
    const chunks: Buffer[] = []
    let total = 0
    let done = false
    const finish = (value: { ok: true; body: Buffer } | { ok: false; reason: string }) => {
      if (done) return
      done = true
      resolve(value)
    }
    req.on("data", (chunk: Buffer) => {
      total += chunk.byteLength
      if (total > limit) {
        finish({ ok: false, reason: "BODY_TOO_LARGE" })
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on("end", () => finish({ ok: true, body: Buffer.concat(chunks) }))
    req.on("error", () => finish({ ok: false, reason: "BODY_ERROR" }))
    req.on("aborted", () => finish({ ok: false, reason: "BODY_ABORTED" }))
  })
}

function json(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  })
  res.end(body)
}

/**
 * `df`'s Use%: blocks in use over the space a non-root writer could still
 * reach, rounded up. Reproduced here rather than derived from total/free because
 * the app box reads its own disk with `df -P /`, and both boxes must cross the
 * same threshold at the same moment — a formula that counted the reserved
 * blocks (5 % on ext4) would report ~4 points lower and alert late.
 */
export function diskPercent(stats: { blocks: number; bfree: number; bavail: number }): number {
  const used = Math.max(0, stats.blocks - stats.bfree)
  const usable = used + Math.max(0, stats.bavail)
  if (!Number.isFinite(usable) || usable <= 0) return 0
  return Math.min(100, Math.ceil((used * 100) / usable))
}

/**
 * Free and total bytes of the filesystem the bundle lives on, plus the
 * percentage the doctor judges. This is the one number the app box cannot learn
 * any other way: the sandbox runs no container that could go unhealthy, so a
 * root filesystem with nothing left breaks every parse while every check on the
 * other box stays green. Best-effort by design — an engine without `statfs`
 * reports nothing rather than failing a health probe.
 */
export async function diskSummary(
  path: string,
): Promise<{ total_bytes: number; free_bytes: number; percent: number } | null> {
  try {
    const stats = await statfs(path)
    // `bavail`, not `bfree`: the bytes a process that is not root can actually
    // use, which is what the parser and a bundle install need.
    const total_bytes = stats.blocks * stats.bsize
    const free_bytes = stats.bavail * stats.bsize
    if (!Number.isFinite(total_bytes) || !Number.isFinite(free_bytes) || total_bytes <= 0) return null
    return { total_bytes, free_bytes, percent: diskPercent(stats) }
  } catch {
    return null
  }
}

async function handle(state: RunnerState, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const path = new URL(req.url ?? "/", "http://runner").pathname

  if (path === RUNNER_HEALTH_PATH) {
    // The disk is measured per request, not at boot: the app box's doctor asks
    // once a morning, and a box that filled up overnight must answer with the
    // filesystem it has now. Nothing else on this host is a container, so a
    // full sandbox goes unhealthy nowhere except here.
    const disk = await diskSummary(state.env.bundle)
    json(res, 200, {
      ok: state.probeOk,
      version: RUNNER_PROTOCOL_VERSION,
      runsc_version: state.runscVersion,
      parser_version: state.parserVersion,
      bundle_digest: state.bundleDigest,
      probe_ms: state.probeMs,
      probe_error: state.probeError,
      active_jobs: state.active,
      wall_time_ms: state.env.wallTimeMs,
      // Still no secret and no input byte: a percentage, a byte count and a
      // total. `disk_percent` is what the doctor alerts on; the bytes are there
      // so a human reading the same line can see how much room is left.
      ...(disk
        ? {
            disk_percent: disk.percent,
            disk_total_bytes: disk.total_bytes,
            disk_free_bytes: disk.free_bytes,
          }
        : {}),
    })
    return
  }

  if (path !== RUNNER_PATH) {
    json(res, 404, { error: "NOT_FOUND" })
    return
  }
  if (req.method !== "POST") {
    json(res, 405, { error: "METHOD_NOT_ALLOWED" })
    return
  }

  const body = await readBody(req, state.env.maxBodyBytes)
  if (!body.ok) {
    json(res, body.reason === "BODY_TOO_LARGE" ? 413 : 400, { error: body.reason })
    return
  }

  const now = Date.now()
  const verified = verifyRunnerRequest({
    secret: state.env.secret,
    headers: req.headers,
    body: body.body,
    now,
    seenNonce: (nonce) => {
      for (const [key, expiry] of state.seenNonces) {
        if (expiry < now) state.seenNonces.delete(key)
      }
      if (state.seenNonces.has(nonce)) return true
      state.seenNonces.set(nonce, now + REPLAY_WINDOW_MS)
      return false
    },
  })
  if (!verified.ok) {
    log("runner.refused", { reason: verified.reason, status: verified.status })
    json(res, verified.status, { error: verified.reason })
    return
  }

  if (state.active >= state.env.concurrency) {
    json(res, 429, { error: "BUSY" })
    return
  }

  state.active += 1
  try {
    const outcome = await runJob(state.env, body.body, verified.context, Math.min(state.env.wallTimeMs, verified.wallTimeMs))
    log("runner.parse", {
      job_id: verified.context.job_id,
      exit_code: outcome.exit_code,
      signal: outcome.signal,
      timed_out: outcome.timed_out,
      oversized: outcome.oversized,
      duration_ms: outcome.duration_ms,
      stdout_bytes: outcome.stdout_bytes,
      stderr_bytes: outcome.stderr_bytes,
    })
    json(res, 200, outcome)
  } catch {
    log("runner.error", { job_id: verified.context.job_id })
    json(res, 500, { error: "JOB_FAILED" })
  } finally {
    state.active -= 1
  }
}

export async function startRunner(env: RunnerEnv): Promise<{ close: () => Promise<void>; state: RunnerState }> {
  await mkdir(env.jobsRoot, { recursive: true, mode: 0o711 })
  await chmod(env.jobsRoot, 0o711)
  await mkdir(env.stateRoot, { recursive: true, mode: 0o700 })
  await access(join(env.bundle, RUNSC_ROOTFS_DIR, "usr", "local", "bin", "python3"))

  const manifest = await readFile(join(env.bundle, "manifest.json"), "utf8")
    .then((text) => JSON.parse(text) as { bundle_sha256?: string })
    .catch(() => ({}) as { bundle_sha256?: string })

  const state: RunnerState = {
    env,
    runscVersion: await runscVersion(env.runscBin),
    parserVersion: "unknown",
    bundleDigest: typeof manifest.bundle_sha256 === "string" ? manifest.bundle_sha256 : null,
    probeOk: false,
    probeMs: 0,
    probeError: null,
    active: 0,
    seenNonces: new Map(),
  }

  await probe(state)
  if (!state.probeOk) {
    throw new Error(`runner probe failed: ${state.probeError ?? "unknown"}`)
  }

  const server = createServer((req, res) => {
    void handle(state, req, res).catch(() => {
      if (!res.headersSent) json(res, 500, { error: "INTERNAL" })
    })
  })
  server.headersTimeout = 15_000
  server.requestTimeout = 90_000

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(env.port, env.bind, () => resolve())
  })

  // The disk rides on the boot line too, so the install transcript itself says
  // what the box had when it went up — the health endpoint answers the same
  // question later, per request.
  const bootDisk = await diskSummary(env.bundle)
  log("runner.ready", {
    bind: env.bind,
    port: env.port,
    runsc_version: state.runscVersion,
    parser_version: state.parserVersion,
    bundle_digest: state.bundleDigest,
    probe_ms: state.probeMs,
    wall_time_ms: env.wallTimeMs,
    disk_percent: bootDisk?.percent ?? null,
    disk_free_bytes: bootDisk?.free_bytes ?? null,
  })

  return {
    state,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

async function main(): Promise<void> {
  let env: RunnerEnv
  try {
    env = readEnv()
  } catch (error) {
    log("runner.invalid_environment", { error: error instanceof Error ? error.message : "unknown" })
    process.exitCode = 1
    return
  }

  try {
    const runner = await startRunner(env)
    const shutdown = async (signal: string) => {
      log("runner.stopping", { signal })
      await runner.close()
      process.exit(0)
    }
    process.on("SIGTERM", () => void shutdown("SIGTERM"))
    process.on("SIGINT", () => void shutdown("SIGINT"))
  } catch (error) {
    log("runner.boot_failed", { error: error instanceof Error ? error.message : "unknown" })
    process.exitCode = 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main()
}
