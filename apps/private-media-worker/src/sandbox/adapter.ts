import { createHash } from "node:crypto"
import { spawn } from "node:child_process"
import { access, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { IMAGE_PREVIEW_MAX_BYTES, IMAGE_SOURCE_MAX_BYTES, IMAGE_WALL_TIME_MS } from "../image-limits.ts"
import type { ImageFormat } from "../image-limits.ts"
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
