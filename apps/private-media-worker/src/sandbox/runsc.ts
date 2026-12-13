/**
 * The gVisor (`runsc`) launcher, shared by the worker (which asks for a parse)
 * and the host-level runner (which executes it).
 *
 * ONE implementation, two callers: the argv and the OCI spec below are what the
 * runner actually executes, so a unit test over them is a test over the real
 * boundary — not a description of one.
 *
 * Deployment shape (PLAN §13, item 2568): the worker keeps the R2 credential
 * and runs on the app box; a host-level runner on the sandbox box owns the
 * `runsc` invocation because `runsc` needs host privileges. The runner holds no
 * storage, database, queue or mail credential — only the HMAC secret that
 * authenticates its private-network channel.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto"

import { meshParserArgs, failureCodeFor, PARSER_WALL_TIME_MS, type ChildOutcome, type MeshFailureCode, type MeshSandboxContext } from "./mesh-protocol.ts"

/** Measured on the sandbox box: systrap is the platform this kernel allows. */
export const RUNSC_PLATFORM = "systrap"
export const RUNSC_BIN = "/usr/bin/runsc"
export const RUNSC_MEMORY_BYTES = 1_610_612_736 // 1.5 GiB
export const RUNSC_CPU_QUOTA = 200_000
export const RUNSC_CPU_PERIOD = 100_000
export const RUNSC_PIDS = 64
export const RUNSC_TMP_BYTES = 268_435_456 // 256 MiB, §8.7.3 E1
export const RUNSC_UID = 10_001
export const RUNSC_GID = 10_001

/** Inside the sandbox: the read-only input bind and the writable tmpfs. */
export const RUNSC_INPUT_DIR = "/input"
export const RUNSC_INPUT_NAME = "input.bin"
export const RUNSC_INPUT_PATH = `${RUNSC_INPUT_DIR}/${RUNSC_INPUT_NAME}`
export const RUNSC_TMP_DIR = "/tmp"
export const RUNSC_ROOTFS_DIR = "rootfs"

/** Default host paths; the runner's env may override every one. */
export const RUNSC_DEFAULT_STATE_ROOT = "/var/lib/forma-parser/state"
export const RUNSC_DEFAULT_BUNDLE = "/var/lib/forma-parser/bundle"

/** The private-network channel's protocol version. */
export const RUNNER_PROTOCOL_VERSION = 1
export const RUNNER_PATH = "/v1/parse"
export const RUNNER_HEALTH_PATH = "/v1/health"

export type RunscArgvInput = {
  containerId: string
  bundlePath: string
  stateRoot: string
}

/**
 * `runsc` argv for one job. The parser's six arguments are NOT here: they live
 * in the OCI `process.args`, which is the only place a container command can be
 * expressed.
 */
export function meshRunscArgv(input: RunscArgvInput): string[] {
  return [
    "--root",
    input.stateRoot,
    "--network=none",
    `--platform=${RUNSC_PLATFORM}`,
    "run",
    "--bundle",
    input.bundlePath,
    input.containerId,
  ]
}

/**
 * The OCI spec for one parse. `memory.swap.max` is load-bearing on this kernel:
 * `linux.resources.memory.limit` alone left a 512 MiB allocation alive under a
 * 256 MiB ceiling, and `unified.memory.swap.max=0` is what made the cgroup kill
 * it at the limit (measured 2026-12-13, runsc release-20261207.4).
 */
export function meshOciConfig(input: {
  rootfsPath: string
  jobDir: string
  context: MeshSandboxContext
}): Record<string, unknown> {
  return {
    ociVersion: "1.0.0",
    process: {
      terminal: false,
      user: { uid: RUNSC_UID, gid: RUNSC_GID },
      args: ["/usr/local/bin/python3", ...meshParserArgs(RUNSC_INPUT_PATH, input.context)],
      env: [
        "PATH=/usr/local/bin:/usr/bin:/bin",
        `HOME=${RUNSC_TMP_DIR}`,
        `TMPDIR=${RUNSC_TMP_DIR}`,
        "LANG=C",
        "PYTHONDONTWRITEBYTECODE=1",
      ],
      cwd: RUNSC_TMP_DIR,
      capabilities: {
        bounding: [],
        effective: [],
        inheritable: [],
        permitted: [],
        ambient: [],
      },
      noNewPrivileges: true,
      rlimits: [
        { type: "RLIMIT_NOFILE", hard: 256, soft: 256 },
        { type: "RLIMIT_CORE", hard: 0, soft: 0 },
      ],
    },
    root: { path: input.rootfsPath, readonly: true },
    hostname: "forma-mesh",
    mounts: [
      { destination: "/proc", type: "proc", source: "proc", options: ["nosuid", "noexec", "nodev"] },
      {
        destination: "/dev",
        type: "tmpfs",
        source: "tmpfs",
        options: ["nosuid", "noexec", "nodev", "mode=755", "size=65536k"],
      },
      { destination: "/sys", type: "sysfs", source: "sysfs", options: ["nosuid", "noexec", "nodev", "ro"] },
      {
        destination: RUNSC_TMP_DIR,
        type: "tmpfs",
        source: "tmpfs",
        options: ["rw", "nosuid", "noexec", "nodev", `size=${RUNSC_TMP_BYTES}`],
      },
      {
        destination: RUNSC_INPUT_DIR,
        type: "bind",
        source: input.jobDir,
        options: ["rbind", "ro", "nosuid", "noexec", "nodev"],
      },
    ],
    linux: {
      namespaces: [
        { type: "pid" },
        { type: "network" },
        { type: "ipc" },
        { type: "uts" },
        { type: "mount" },
      ],
      resources: {
        memory: { limit: RUNSC_MEMORY_BYTES, swap: 0 },
        cpu: { quota: RUNSC_CPU_QUOTA, period: RUNSC_CPU_PERIOD },
        pids: { limit: RUNSC_PIDS },
        unified: {
          "memory.max": String(RUNSC_MEMORY_BYTES),
          "memory.swap.max": "0",
        },
      },
    },
  }
}

export type RunnerHeaders = Record<string, string>

/** The canonical string both sides sign; every field the runner acts on is in it. */
export function canonicalRequest(input: {
  timestamp: string
  nonce: string
  bodySha256: string
  wallTimeMs: number
  context: MeshSandboxContext
}): string {
  return [
    `forma-mesh-parser.v${RUNNER_PROTOCOL_VERSION}`,
    input.timestamp,
    input.nonce,
    input.bodySha256,
    String(input.wallTimeMs),
    input.context.job_id,
    input.context.asset_id,
    String(input.context.spec_revision),
    input.context.sha256,
    input.context.extension,
  ].join("\n")
}

export function signRunnerRequest(secret: string, canonical: string): string {
  return createHmac("sha256", secret).update(canonical).digest("hex")
}

export function bodySha256(body: Uint8Array): string {
  return createHash("sha256").update(body).digest("hex")
}

export function runnerHeaders(input: {
  secret: string
  body: Uint8Array
  context: MeshSandboxContext
  wallTimeMs?: number
  now?: number
  nonce?: string
}): RunnerHeaders {
  const timestamp = String(Math.floor((input.now ?? Date.now()) / 1000))
  const nonce = input.nonce ?? randomBytes(16).toString("hex")
  const wallTimeMs = input.wallTimeMs ?? PARSER_WALL_TIME_MS
  const canonical = canonicalRequest({
    timestamp,
    nonce,
    bodySha256: bodySha256(input.body),
    wallTimeMs,
    context: input.context,
  })
  return {
    "content-type": "application/octet-stream",
    "x-forma-runner-version": String(RUNNER_PROTOCOL_VERSION),
    "x-forma-timestamp": timestamp,
    "x-forma-nonce": nonce,
    "x-forma-wall-ms": String(wallTimeMs),
    "x-forma-job-id": input.context.job_id,
    "x-forma-asset-id": input.context.asset_id,
    "x-forma-spec-revision": String(input.context.spec_revision),
    "x-forma-sha256": input.context.sha256,
    "x-forma-extension": input.context.extension,
    "x-forma-signature": signRunnerRequest(input.secret, canonical),
  }
}

export type VerifiedRunnerRequest =
  | { ok: true; context: MeshSandboxContext; wallTimeMs: number }
  | { ok: false; status: number; reason: string }

/**
 * The runner's half of the signature check. `seenNonce` is called only for a
 * request whose signature and clock already passed, so a bad signature cannot
 * fill the replay cache.
 */
export function verifyRunnerRequest(input: {
  secret: string
  headers: Record<string, string | string[] | undefined>
  body: Uint8Array
  now?: number
  windowSeconds?: number
  seenNonce?: (nonce: string) => boolean
}): VerifiedRunnerRequest {
  const read = (name: string): string | null => {
    const value = input.headers[name]
    if (typeof value === "string") return value
    if (Array.isArray(value) && value.length === 1) return value[0] ?? null
    return null
  }

  if (read("x-forma-runner-version") !== String(RUNNER_PROTOCOL_VERSION)) {
    return { ok: false, status: 400, reason: "RUNNER_VERSION" }
  }
  const timestamp = read("x-forma-timestamp")
  const nonce = read("x-forma-nonce")
  const wallTime = read("x-forma-wall-ms")
  const jobId = read("x-forma-job-id")
  const assetId = read("x-forma-asset-id")
  const revision = read("x-forma-spec-revision")
  const sha256 = read("x-forma-sha256")
  const extension = read("x-forma-extension")
  const signature = read("x-forma-signature")
  if (!timestamp || !nonce || !wallTime || !jobId || !assetId || !revision || !sha256 || !extension || !signature) {
    return { ok: false, status: 401, reason: "RUNNER_AUTH_MISSING" }
  }
  if (!/^[a-f0-9]{32,64}$/.test(nonce)) return { ok: false, status: 401, reason: "RUNNER_NONCE" }
  if (!/^[a-f0-9]{64}$/.test(signature)) return { ok: false, status: 401, reason: "RUNNER_SIGNATURE" }
  if (!/^[0-9]{4,6}$/.test(wallTime)) return { ok: false, status: 400, reason: "RUNNER_WALL_TIME" }
  const wallTimeMs = Number(wallTime)
  if (wallTimeMs < 1_000 || wallTimeMs > 120_000) {
    return { ok: false, status: 400, reason: "RUNNER_WALL_TIME" }
  }
  if (!/^[a-f0-9]{64}$/.test(sha256)) return { ok: false, status: 400, reason: "RUNNER_SHA256" }
  if (!/^[1-9][0-9]{0,8}$/.test(revision)) return { ok: false, status: 400, reason: "RUNNER_REVISION" }
  if (!/^(stl|obj|3mf)$/.test(extension)) return { ok: false, status: 400, reason: "RUNNER_EXTENSION" }
  if (!/^[0-9a-fA-F-]{36}$/.test(jobId)) return { ok: false, status: 400, reason: "RUNNER_JOB_ID" }
  if (assetId.length < 1 || assetId.length > 128) return { ok: false, status: 400, reason: "RUNNER_ASSET_ID" }

  const seconds = Number(timestamp)
  if (!Number.isInteger(seconds)) return { ok: false, status: 401, reason: "RUNNER_TIMESTAMP" }
  const nowSeconds = Math.floor((input.now ?? Date.now()) / 1000)
  const window = input.windowSeconds ?? 60
  if (Math.abs(nowSeconds - seconds) > window) {
    return { ok: false, status: 401, reason: "RUNNER_TIMESTAMP" }
  }

  const canonical = canonicalRequest({
    timestamp,
    nonce,
    bodySha256: bodySha256(input.body),
    wallTimeMs,
    context: {
      job_id: jobId,
      asset_id: assetId,
      spec_revision: Number(revision),
      sha256,
      extension,
    },
  })
  const expected = signRunnerRequest(input.secret, canonical)
  const left = Buffer.from(expected, "hex")
  const right = Buffer.from(signature, "hex")
  if (left.length !== right.length || !timingSafeEqual(left, right)) {
    return { ok: false, status: 401, reason: "RUNNER_SIGNATURE" }
  }
  if (input.seenNonce?.(nonce)) return { ok: false, status: 409, reason: "RUNNER_REPLAY" }

  return {
    ok: true,
    wallTimeMs,
    context: {
      job_id: jobId,
      asset_id: assetId,
      spec_revision: Number(revision),
      sha256,
      extension,
    },
  }
}

export type RunnerResponse = {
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

/**
 * The runner's answer → either the parser's stdout or one coded failure. HTTP
 * status carries the infrastructure verdict: a refused credential is a
 * configuration fault (`sandbox_exit`, fail closed), a busy or unavailable
 * runner is retryable (`transient_parser_error`).
 */
export function parseRunnerResponse(
  status: number,
  payload: unknown,
  options: { maxStdoutBytes: number },
): RunnerResponse {
  if (status !== 200) {
    if (status === 429 || status >= 500) throw new RunnerFailure("transient_parser_error")
    throw new RunnerFailure("sandbox_exit")
  }

  const record = payload as Partial<RunnerResponse> | null
  if (
    !record ||
    record.version !== RUNNER_PROTOCOL_VERSION ||
    typeof record.timed_out !== "boolean" ||
    typeof record.oversized !== "boolean" ||
    typeof record.stdout !== "string" ||
    !Number.isInteger(record.stdout_bytes) ||
    !Number.isInteger(record.stderr_bytes) ||
    !Number.isInteger(record.duration_ms) ||
    typeof record.container_id !== "string" ||
    !(record.signal === null || typeof record.signal === "string")
  ) {
    throw new RunnerFailure("sandbox_exit")
  }
  const exitCode = record.exit_code
  if (!(exitCode === null || (typeof exitCode === "number" && Number.isInteger(exitCode) && exitCode >= 0 && exitCode <= 255))) {
    throw new RunnerFailure("sandbox_exit")
  }
  record.exit_code = exitCode

  if (record.timed_out) throw new RunnerFailure("timeout")
  if (record.oversized || (record.stdout_bytes as number) > options.maxStdoutBytes) {
    throw new RunnerFailure("sandbox_exit")
  }
  const parsed = record as RunnerResponse
  if (parsed.exit_code !== 0 || parsed.signal !== null) {
    throw new RunnerFailure(
      failureCodeFor({
        code: parsed.exit_code,
        signal: parsed.signal as NodeJS.Signals | null,
        timedOut: false,
        spawnError: false,
        stdout: "",
        stdoutBytes: 0,
        stderrBytes: 0,
      }),
    )
  }
  return parsed
}

/** A failure already mapped into the four-code vocabulary. */
export class RunnerFailure extends Error {
  readonly code: MeshFailureCode

  constructor(code: MeshFailureCode) {
    super(code)
    this.name = "RunnerFailure"
    this.code = code
  }
}
