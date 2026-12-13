#!/usr/bin/env node
/**
 * Boundary proofs for the gVisor parser (PLAN §9.7 item 2568).
 *
 * 1. The 1.5 GiB cgroup: the parser's own caps keep a legal mesh below 1.5 GiB,
 *    so an "oversized mesh" that reaches the cgroup cannot be produced from the
 *    intake contract. This runs a controlled 2 GiB allocator through the
 *    **same** `meshOciConfig`/`meshRunscArgv` the runner uses and reads back
 *    exit 137 -> `resource_limit`.
 * 2. No egress: a socket connect from inside the same sandbox must fail.
 *
 * Run on the sandbox box as root:
 *   sudo /usr/local/bin/node scripts/verify-runsc-limits.mjs
 */
import { execFile, spawn } from "node:child_process"
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

const runnerDir = process.env.RUNNER_DIR ?? "/opt/forma-parser/runner"
const { meshOciConfig, meshRunscArgv } = await import(pathToFileURL(join(runnerDir, "runsc.js")).href)
const { failureCodeFor } = await import(pathToFileURL(join(runnerDir, "mesh-protocol.js")).href)

const bundle = process.env.PARSER_RUNNER_BUNDLE ?? "/var/lib/forma-parser/bundle"
const stateRoot = process.env.PARSER_RUNNER_STATE ?? "/var/lib/forma-parser/state"
const jobsRoot = process.env.PARSER_RUNNER_JOBS ?? "/var/lib/forma-parser/jobs"

const context = {
  job_id: "6f1a1c0e-5c3b-4b8f-9a6f-2f6a1b0c9d8e",
  asset_id: "qasset_limit_proof",
  spec_revision: 1,
  sha256: "a".repeat(64),
  extension: "stl",
}

async function runWithArgs(code, label, containerId) {
  const jobDir = await mkdtemp(join(jobsRoot, "limit-proof-"))
  await chmod(jobDir, 0o711)
  await writeFile(join(jobDir, "input.bin"), "", { mode: 0o644 })
  const config = meshOciConfig({ rootfsPath: join(bundle, "rootfs"), jobDir, context })
  config.process.args = ["/usr/local/bin/python3", "-c", code]
  await writeFile(join(jobDir, "config.json"), JSON.stringify(config), { mode: 0o600 })

  const started = Date.now()
  const outcome = await new Promise((resolve) => {
    const child = spawn("/usr/bin/runsc", meshRunscArgv({ containerId, bundlePath: jobDir, stateRoot }), {
      cwd: jobDir,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (chunk) => {
      if (stdout.length < 2_048) stdout += chunk.toString("utf8")
    })
    child.stderr.on("data", (chunk) => {
      if (stderr.length < 2_048) stderr += chunk.toString("utf8")
    })
    child.on("error", () => resolve({ code: null, signal: null, stdout, stderr }))
    child.on("close", (exitCode, signal) => resolve({ code: exitCode, signal, stdout, stderr }))
  })

  await new Promise((resolve) => {
    execFile("/usr/bin/runsc", ["--root", stateRoot, "delete", "--force", containerId], { timeout: 10_000 }, () => resolve())
  })
  await rm(jobDir, { recursive: true, force: true })
  return { label, duration_ms: Date.now() - started, ...outcome }
}

const allocator = [
  "import mmap",
  "size = 2 * 1024 * 1024 * 1024",
  "m = mmap.mmap(-1, size)",
  "chunk = b'a' * (1024 * 1024)",
  "for i in range(0, size, len(chunk)):",
  "    m.seek(i)",
  "    m.write(chunk)",
  "print('allocated', size, flush=True)",
].join("\n")

const memory = await runWithArgs(allocator, "2 GiB allocation", `fm-limit-${process.pid}-mem`)
const mapped = failureCodeFor({ ...memory, timedOut: false, spawnError: false, stdoutBytes: 0 })
console.log(
  JSON.stringify({
    case: "controlled 2 GiB allocation under the 1.5 GiB cgroup",
    exit_code: memory.code,
    signal: memory.signal,
    duration_ms: memory.duration_ms,
    stdout: memory.stdout.trim().slice(0, 80),
    stderr_bytes: memory.stderr.length,
    mapped,
  }),
)

const networkCode = [
  "import socket",
  "socket.setdefaulttimeout(2)",
  "socket.create_connection(('1.1.1.1', 80))",
  "print('CONNECTED')",
].join("\n")
const network = await runWithArgs(networkCode, "socket connect", `fm-limit-${process.pid}-net`)
const egressBlocked =
  network.code !== 0 &&
  /Network is unreachable|Errno 101|No route to host|Connection refused|timed out/i.test(network.stderr)
console.log(
  JSON.stringify({
    case: "socket egress from inside the sandbox",
    exit_code: network.code,
    signal: network.signal,
    duration_ms: network.duration_ms,
    stdout: network.stdout.trim().slice(0, 40),
    stderr: network.stderr.trim().split("\n").pop()?.slice(0, 120) ?? "",
    egress_blocked: egressBlocked,
  }),
)

if (mapped !== "resource_limit" || !egressBlocked) process.exit(1)
