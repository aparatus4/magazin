/**
 * The worker-side half of the parser protocol (PROTOCOL.md).
 *
 * These values are shared by the `direct` spawn (development), the gVisor
 * runner (deployment) and the tests, so the argv, the failure vocabulary and
 * the wall clock cannot drift between the three.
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

export class MeshSandboxError extends Error {
  readonly code: MeshFailureCode

  constructor(code: MeshFailureCode) {
    super(code)
    this.name = "MeshSandboxError"
    this.code = code
  }
}

/** The parser's stdout budget, and the supervisor's read ceiling for it. */
export const PARSER_MAX_OUTPUT_BYTES = 64 * 1024

/** `PROTOCOL.md`: 60 s wall clock, then SIGKILL. */
export const PARSER_WALL_TIME_MS = 60_000

/** The parser's own budget is 55 s, below the supervisor's kill (PROTOCOL.md). */
export const PARSER_INTERNAL_DEADLINE_SECONDS = 55

/**
 * The command line the parser documents in `parser/PROTOCOL.md`. Building it in
 * one function keeps the protocol and every spawn in agreement.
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

export type ChildOutcome = {
  code: number | null
  signal: NodeJS.Signals | null
  timedOut: boolean
  spawnError: boolean
  stdout: string
  stdoutBytes: number
  stderrBytes: number
}

/**
 * Exit code → failure code. `PROTOCOL.md` owns this table; the parser treats a
 * hostile file as an ordinary result, so anything non-zero is infrastructure.
 *
 * `runsc run` reports a container killed by a signal as `128 + n` and exits 0
 * for a result document. That makes 137 the OOM kill (SIGKILL) — the one code
 * the four-code vocabulary calls `resource_limit` — while a plain parser crash
 * is a sandbox exit, not a transient infrastructure error.
 */
export function failureCodeFor(outcome: ChildOutcome): MeshFailureCode {
  if (outcome.timedOut) return "timeout"
  if (outcome.signal === "SIGKILL" && outcome.code === null) {
    // Killed from outside the wall clock: the cgroup's OOM killer looks exactly
    // like this, and a memory refusal is retryable at the same input size only
    // after the box is healthy.
    return "resource_limit"
  }
  if (outcome.code === 137) return "resource_limit"
  if (outcome.code === 2 || outcome.code === 3) return "sandbox_exit"
  if (outcome.code !== null && outcome.code >= 128) return "sandbox_exit"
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

/** A closed tetrahedron as a binary STL: the boot probe's input. */
export function tetrahedronStl(): Buffer {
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
  buffer.write("FORMA bootstrap tetrahedron", 0, "ascii")
  buffer.writeUInt32LE(faces.length, 80)
  faces.forEach((face, index) => {
    let offset = 84 + index * 50 + 12
    for (const vertexIndex of face) {
      const vertex = vertices[vertexIndex]!
      for (const value of vertex) {
        buffer.writeFloatLE(value, offset)
        offset += 4
      }
    }
  })
  return buffer
}
