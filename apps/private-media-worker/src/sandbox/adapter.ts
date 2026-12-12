import { createHash } from "node:crypto"
import { spawn } from "node:child_process"
import { access, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { IMAGE_PREVIEW_MAX_BYTES, IMAGE_SOURCE_MAX_BYTES, IMAGE_WALL_TIME_MS } from "../image-limits.ts"
import type { ImageFormat } from "../image-limits.ts"
import { MeshAnalysisResultSchema, PARSER_MAX_OUTPUT_BYTES } from "../mesh-result.ts"
import type { MeshAnalysisResult } from "../mesh-result.ts"
import { REJECTION_REASONS } from "../result.ts"
import type { RejectionReason } from "../result.ts"

/**
 * Trust boundary between the supervisor and the untrusted decoder.
 *
 * The supervisor holds the R2 credential; the child holds nothing. The only
 * things crossing the boundary are one bounded input file, one bounded output
 * file, and a small JSON verdict. The child also gets a hard wall-clock budget:
 * the supervisor sends SIGKILL at the deadline and reports `E_TIMEOUT`, which is
 * what PLAN.md §8.7.3 E10 requires for the mesh parser and what §9.6 requires
 * (15 s) for source photographs.
 *
 * NOTE: process separation is *not* the isolation boundary for Phase 4 mesh
 * parsing — that runs under gVisor (`runsc`) per §8.7.3 E1. For images, the
 * decoder is sharp (a mature, non-executing parser) and the boundary is: no
 * secrets in the environment, no network use, a private temp directory, bounded
 * input/output, and a hard kill.
 */

export type SandboxResult = {
  preview: Buffer
  source: { format: ImageFormat; width: number; height: number; bytes: number }
  previewMeta: { format: "webp"; width: number; height: number; bytes: number; sha256: string }
}

export type ImageSandbox = (input: Uint8Array) => Promise<SandboxResult>

export type SandboxOptions = {
  wallTimeMs?: number
  tmpRoot?: string
  entryPath?: string
}

export class SandboxError extends Error {
  readonly code: RejectionReason

  constructor(code: RejectionReason) {
    super(code)
    this.name = "SandboxError"
    this.code = code
  }
}

/**
 * The child gets an allowlist, never a copy of `process.env`. Anything added
 * here is a deliberate decision; R2/Redis/Medusa/callback secrets must never be.
 */
export function childEnvironment(tempDir: string, nodeEnv = "production"): Record<string, string> {
  return {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: tempDir,
    TMPDIR: tempDir,
    NODE_ENV: nodeEnv,
    LANG: "C",
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

/**
 * Resolves the decoder entry point for both layouts:
 * - source (`node --test`, `pnpm dev`): `src/image-normalizer.ts`
 * - built (`dist/sandbox/adapter.js`): `dist/image-normalizer.js`
 */
export async function resolveDecoderEntry(override?: string): Promise<string> {
  if (override) return override
  const base = new URL("../image-normalizer", import.meta.url)
  for (const candidate of [`${base.href}.ts`, `${base.href}.js`]) {
    const path = fileURLToPath(candidate)
    if (await exists(path)) return path
  }
  throw new SandboxError("E_RESULT")
}

export type SandboxRun = {
  result: SandboxResult
  stdoutBytes: number
  stderrBytes: number
}

export async function runImageSandbox(input: Uint8Array, options: SandboxOptions = {}): Promise<SandboxRun> {
  const wallTimeMs = options.wallTimeMs ?? IMAGE_WALL_TIME_MS
  const entry = await resolveDecoderEntry(options.entryPath)
  const tempDir = await mkdtemp(join(options.tmpRoot ?? tmpdir(), "forma-media-"))
  const inputPath = join(tempDir, "input.bin")
  const outputPath = join(tempDir, "preview.bin")

  try {
    await writeFile(inputPath, input, { mode: 0o600, flag: "wx" })

    const outcome = await new Promise<{
      code: number | null
      timedOut: boolean
      spawnError: boolean
      stdout: string
      stderrBytes: number
    }>((resolve) => {
      let settled = false
      let timedOut = false
      let stderrBytes = 0
      const stdoutChunks: Buffer[] = []
      let stdoutBytes = 0

      const child = spawn(process.execPath, ["--max-old-space-size=512", entry, "--input", inputPath, "--output", outputPath], {
        cwd: tempDir,
        env: childEnvironment(tempDir, process.env.NODE_ENV === "development" ? "development" : "production"),
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      })

      const timer = setTimeout(() => {
        timedOut = true
        child.kill("SIGKILL")
      }, wallTimeMs)

      const finish = (value: {
        code: number | null
        timedOut: boolean
        spawnError: boolean
        stdout: string
        stderrBytes: number
      }) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      }

      child.stdout.on("data", (chunk: Buffer) => {
        if (stdoutBytes >= 8 * 1024) return
        stdoutBytes += chunk.byteLength
        stdoutChunks.push(chunk)
      })
      child.stderr.on("data", (chunk: Buffer) => {
        stderrBytes += chunk.byteLength
      })
      child.on("error", () => {
        child.kill("SIGKILL")
        finish({ code: null, timedOut, spawnError: true, stdout: "", stderrBytes })
      })
      child.on("close", (code) => {
        finish({
          code,
          timedOut,
          spawnError: false,
          stdout: Buffer.concat(stdoutChunks).toString("utf8"),
          stderrBytes,
        })
      })
    })

    if (outcome.timedOut) throw new SandboxError("E_TIMEOUT")
    if (outcome.spawnError) throw new SandboxError("E_RESULT")

    const verdict = parseVerdict(outcome.stdout)
    if (outcome.code !== 0 || !verdict.ok) {
      throw new SandboxError(verdict.ok ? "E_RESULT" : verdict.reason)
    }

    const outputStat = await stat(outputPath)
    if (outputStat.size <= 0 || outputStat.size > IMAGE_PREVIEW_MAX_BYTES) {
      throw new SandboxError("E_OUTPUT")
    }
    if (outputStat.size !== verdict.preview.bytes) throw new SandboxError("E_RESULT")

    const preview = await readFile(outputPath)
    if (preview.byteLength > IMAGE_PREVIEW_MAX_BYTES) throw new SandboxError("E_OUTPUT")
    const digest = createHash("sha256").update(preview).digest("hex")
    if (digest !== verdict.preview.sha256) throw new SandboxError("E_RESULT")

    return {
      result: {
        preview,
        source: verdict.source,
        previewMeta: verdict.preview,
      },
      stdoutBytes: outcome.stdout.length,
      stderrBytes: outcome.stderrBytes,
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
}

type Verdict = { ok: true; source: SandboxResult["source"]; preview: SandboxResult["previewMeta"] } | { ok: false; reason: RejectionReason }

function parseVerdict(stdout: string): Verdict {
  const line = stdout.trim().split("\n").filter((entry) => entry.trim().startsWith("{")).pop()
  if (!line) return { ok: false, reason: "E_RESULT" }

  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return { ok: false, reason: "E_RESULT" }
  }
  if (typeof parsed !== "object" || parsed === null) return { ok: false, reason: "E_RESULT" }

  const record = parsed as Record<string, unknown>
  if (record.ok === false) {
    const reason = record.reason
    if (typeof reason === "string" && (REJECTION_REASONS as readonly string[]).includes(reason)) {
      return { ok: false, reason: reason as RejectionReason }
    }
    return { ok: false, reason: "E_RESULT" }
  }

  const source = record.source as Record<string, unknown> | undefined
  const preview = record.preview as Record<string, unknown> | undefined
  if (!source || !preview) return { ok: false, reason: "E_RESULT" }

  const isPositiveInt = (value: unknown): value is number =>
    typeof value === "number" && Number.isInteger(value) && value > 0
  const isFormat = (value: unknown): value is ImageFormat =>
    value === "jpeg" || value === "png" || value === "webp"

  if (
    !isFormat(source.format) ||
    !isPositiveInt(source.width) ||
    !isPositiveInt(source.height) ||
    !isPositiveInt(source.bytes) ||
    source.bytes > IMAGE_SOURCE_MAX_BYTES ||
    preview.format !== "webp" ||
    !isPositiveInt(preview.width) ||
    !isPositiveInt(preview.height) ||
    !isPositiveInt(preview.bytes) ||
    typeof preview.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(preview.sha256)
  ) {
    return { ok: false, reason: "E_RESULT" }
  }

  return {
    ok: true,
    source: { format: source.format, width: source.width, height: source.height, bytes: source.bytes },
    preview: {
      format: "webp",
      width: preview.width,
      height: preview.height,
      bytes: preview.bytes,
      sha256: preview.sha256,
    },
  }
}

/** 1×1 transparent PNG, used only by the boot probe. */
const PROBE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
)

/**
 * Boot probe: proves the decoder can actually run inside its sandbox before the
 * worker accepts a single job. A sandbox that cannot spawn must not silently
 * reject every upload (PLAN.md §8.7.3 E1: startup fails if the probe fails).
 */
export async function probeImageSandbox(options: SandboxOptions = {}): Promise<void> {
  const probe = await runImageSandbox(PROBE_PNG, { ...options, wallTimeMs: options.wallTimeMs ?? 10_000 })
  if (probe.result.previewMeta.width !== 1 || probe.result.previewMeta.height !== 1) {
    throw new SandboxError("E_RESULT")
  }
}

/* ------------------------------------------------------------------------- *
 * Mesh parser sandbox (§9.7 items 2567/2568)
 *
 * The supervisor holds the R2 credential and the bytes; the parser holds
 * nothing. What crosses: one file in, one bounded JSON document out. The parser
 * is Python (`apps/private-media-worker/parser/`), invoked as a child process
 * with an allowlisted environment, a private working directory and a hard kill.
 *
 * ISOLATION. A plain child process is **not** the Phase 4 boundary: a hostile
 * mesh parser must run under gVisor/microVM (§8.7.3 E1, §9.7 item 2568). This
 * adapter therefore has two modes:
 *
 *   - `direct` — the development shortcut. It spawns the interpreter directly
 *     with no kernel isolation. It is refused at boot in production, so an
 *     unisolated parser can never accept a customer file there.
 *   - `runsc`  — the deployment mode. It is deliberately unimplemented until
 *     item 2568 proves a gVisor bundle on the sandbox box; resolving it today
 *     throws, which fails the boot closed rather than pretending.
 */

export type MeshFailureCode = "timeout" | "sandbox_exit" | "resource_limit" | "transient_parser_error"

export type MeshSandboxMode = "direct" | "runsc"

export type MeshSandboxContext = {
  job_id: string
  asset_id: string
  spec_revision: number
  /** The digest Medusa measured; the parser re-measures and must agree. */
  sha256: string
  /** From the object key; a hint for preflight, never trusted over magic. */
  extension: string
}

export type MeshSandbox = (input: Uint8Array, context: MeshSandboxContext) => Promise<MeshAnalysisResult>

export type MeshSandboxOptions = {
  mode?: MeshSandboxMode
  /** Interpreter or launcher command; `runsc` supplies its own. */
  pythonPath?: string
  wallTimeMs?: number
  tmpRoot?: string
}

export class MeshSandboxError extends Error {
  readonly code: MeshFailureCode

  constructor(code: MeshFailureCode) {
    super(code)
    this.name = "MeshSandboxError"
    this.code = code
  }
}

export const PARSER_WALL_TIME_MS = 60_000

/**
 * The command line the parser documents in `parser/PROTOCOL.md`. Building it in
 * one function keeps the protocol and the spawn in agreement.
 */
export function meshParserArgs(inputPath: string, context: MeshSandboxContext): string[] {
  return [
    "-m",
    "forma_mesh_parser.main",
    "--input",
    inputPath,
    "--extension",
    context.extension,
    "--expected-sha256",
    context.sha256,
    "--job-id",
    context.job_id,
    "--asset-id",
    context.asset_id,
    "--spec-revision",
    String(context.spec_revision),
  ]
}

/**
 * The parser's environment. Anything added here is a deliberate decision:
 * storage, Redis, Medusa and callback credentials must never be.
 */
export function parserEnvironment(tempDir: string): Record<string, string> {
  return {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: tempDir,
    TMPDIR: tempDir,
    LANG: "C",
    PYTHONDONTWRITEBYTECODE: "1",
  }
}

type ChildOutcome = {
  code: number | null
  signal: NodeJS.Signals | null
  timedOut: boolean
  spawnError: boolean
  stdout: string
  stdoutBytes: number
  stderrBytes: number
}

/** One spawn with a wall clock, a bounded stdout and no inherited stdio. */
async function spawnBounded(
  command: string,
  args: string[],
  options: { cwd: string; env: Record<string, string>; wallTimeMs: number },
): Promise<ChildOutcome> {
  return await new Promise<ChildOutcome>((resolve) => {
    let settled = false
    let timedOut = false
    let stdoutBytes = 0
    const stdoutChunks: Buffer[] = []

    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    })

    const timer = setTimeout(() => {
      timedOut = true
      child.kill("SIGKILL")
    }, options.wallTimeMs)

    let stderrBytes = 0

    const finish = (value: ChildOutcome) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.byteLength
      if (stdoutBytes > PARSER_MAX_OUTPUT_BYTES) {
        // A document larger than its contract is not a document.
        child.kill("SIGKILL")
        return
      }
      stdoutChunks.push(chunk)
    })
    child.stderr.on("data", (chunk: Buffer) => {
      stderrBytes += chunk.byteLength
    })
    child.on("error", () => {
      child.kill("SIGKILL")
      finish({ code: null, signal: null, timedOut, spawnError: true, stdout: "", stdoutBytes, stderrBytes })
    })
    child.on("close", (code, signal) => {
      finish({
        code,
        signal,
        timedOut,
        spawnError: false,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stdoutBytes,
        stderrBytes,
      })
    })
  })
}

/**
 * Exit code → failure code. `PROTOCOL.md` owns this table; the parser treats a
 * hostile file as an ordinary result, so anything non-zero is infrastructure.
 */
export function failureCodeFor(outcome: ChildOutcome): MeshFailureCode {
  if (outcome.timedOut) return "timeout"
  if (outcome.signal === "SIGKILL" && outcome.code === null) {
    // Killed from outside the wall clock: the cgroup's OOM killer looks exactly
    // like this, and a memory refusal is retryable at the same input size only
    // after the box is healthy.
    return "resource_limit"
  }
  if (outcome.code === 3 || outcome.code === 2) return "sandbox_exit"
  if (outcome.code === 4 || (outcome.code !== 0 && outcome.code !== null)) {
    return "transient_parser_error"
  }
  return "sandbox_exit"
}

/** The last JSON object line on stdout, or null when the parser said nothing. */
export function parseParserDocument(stdout: string): unknown | null {
  const line = stdout
    .trim()
    .split("\n")
    .map((entry) => entry.trim())
    .filter((entry) => entry.startsWith("{"))
    .pop()
  if (!line) return null
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

/**
 * Resolve the sandbox for this deployment. Production refuses `direct`: the
 * parser must not see a customer file without kernel isolation (item 2568).
 */
export function resolveMeshSandboxMode(input: {
  configured: MeshSandboxMode
  nodeEnv: string | undefined
}): MeshSandboxMode {
  if (input.nodeEnv === "production" && input.configured === "direct") {
    throw new MeshSandboxError("sandbox_exit")
  }
  return input.configured
}

export async function runMeshSandbox(
  input: Uint8Array,
  context: MeshSandboxContext,
  options: MeshSandboxOptions = {},
): Promise<MeshAnalysisResult> {
  const mode = resolveMeshSandboxMode({
    configured: options.mode ?? "direct",
    nodeEnv: process.env.NODE_ENV,
  })

  if (mode === "runsc") {
    // Item 2568 supplies the gVisor bundle and its boot proof. Until then the
    // deployment mode fails closed rather than running unisolated.
    throw new MeshSandboxError("sandbox_exit")
  }

  const command = options.pythonPath ?? "python3"
  const tempDir = await mkdtemp(join(options.tmpRoot ?? tmpdir(), "forma-mesh-"))
  const inputPath = join(tempDir, "input.bin")

  try {
    await writeFile(inputPath, input, { mode: 0o600, flag: "wx" })

    const outcome = await spawnBounded(command, meshParserArgs(inputPath, context), {
      cwd: tempDir,
      env: parserEnvironment(tempDir),
      wallTimeMs: options.wallTimeMs ?? PARSER_WALL_TIME_MS,
    })

    if (outcome.timedOut) throw new MeshSandboxError("timeout")
    if (outcome.spawnError) throw new MeshSandboxError("sandbox_exit")
    if (outcome.code !== 0) throw new MeshSandboxError(failureCodeFor(outcome))

    // A document over the cap was already killed above; treat the truncated
    // capture as a failure rather than parsing half a JSON object.
    if (outcome.stdoutBytes > PARSER_MAX_OUTPUT_BYTES) throw new MeshSandboxError("sandbox_exit")

    const document = parseParserDocument(outcome.stdout)
    if (!document) throw new MeshSandboxError("sandbox_exit")

    const parsed = MeshAnalysisResultSchema.safeParse(document)
    if (!parsed.success) throw new MeshSandboxError("sandbox_exit")
    return parsed.data
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
}

/** The version the parser reports, for the boot log and the allowlist. */
export const PARSER_PROBE = "import forma_mesh_parser as m; print(m.__version__)"

/**
 * Boot probe: the interpreter is present and the parser package imports.
 *
 * It proves importability, not isolation — `runsc` mode is item 2568's proof.
 */
export async function probeMeshSandbox(options: { pythonPath?: string; wallTimeMs?: number } = {}): Promise<string> {
  const command = options.pythonPath ?? "python3"
  const tempDir = await mkdtemp(join(tmpdir(), "forma-mesh-probe-"))

  try {
    const outcome = await spawnBounded(command, ["-c", PARSER_PROBE], {
      cwd: tempDir,
      env: parserEnvironment(tempDir),
      wallTimeMs: options.wallTimeMs ?? 15_000,
    })
    if (outcome.timedOut) throw new MeshSandboxError("timeout")
    if (outcome.spawnError || outcome.code !== 0) throw new MeshSandboxError("sandbox_exit")
    const version = outcome.stdout.trim()
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new MeshSandboxError("sandbox_exit")
    return version
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
}
