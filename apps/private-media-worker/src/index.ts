import { WorkerEnvError, getWorkerEnv } from "./env.ts"
import { startMediaWorker } from "./consumer.ts"
import type { ProcessDeps } from "./consumer.ts"
import { logEvent } from "./log.ts"
import { startMeshWorker } from "./mesh-consumer.ts"
import type { MeshProcessDeps } from "./mesh-consumer.ts"
import { createQuarantineStore } from "./quarantine-store.ts"
import { createQuoteFailureClient, createQuoteResultClient, createResultClient } from "./result-client.ts"
import {
  probeImageSandbox,
  probeMeshSandbox,
  runImageSandbox,
  runMeshSandbox,
} from "./sandbox/adapter.ts"
import { createClamdScanner } from "./scanner.ts"

/**
 * Supervisor entry point.
 *
 * Boot order is deliberate and fail-closed:
 *   1. configuration validates (no value is ever logged),
 *   2. clamd answers PING — a worker that cannot scan must not accept files,
 *   3. the decoder runs a real 1x1 image through its sandbox,
 *   4. when the mesh pipeline is configured, the Python parser imports and
 *      reports a version — and a production deployment without kernel
 *      isolation refuses to boot rather than parse unisolated (2568),
 *   5. only then does a queue consumer start.
 */

async function main(): Promise<void> {
  let env
  try {
    env = getWorkerEnv()
  } catch (error) {
    if (error instanceof WorkerEnvError) {
      logEvent("error", "boot.invalid_environment", { issues: error.issues.join(" | ") })
    } else {
      logEvent("error", "boot.invalid_environment")
    }
    process.exitCode = 1
    return
  }

  const scanner = createClamdScanner({
    host: env.CLAMAV_HOST,
    port: env.CLAMAV_PORT,
    timeoutMs: env.CLAMAV_TIMEOUT_MS,
  })

  if (!(await scanner.ping())) {
    logEvent("error", "boot.clamav_unavailable", { host: env.CLAMAV_HOST, port: env.CLAMAV_PORT })
    process.exitCode = 1
    return
  }

  try {
    await probeImageSandbox()
  } catch (error) {
    logEvent("error", "boot.sandbox_probe_failed", {
      code: error instanceof Error ? error.name : "unknown",
    })
    process.exitCode = 1
    return
  }

  const resultClient = createResultClient({
    url: env.MEDUSA_RESULT_URL,
    keyId: env.MEDIA_RESULT_KEY_ID,
    secret: env.MEDIA_RESULT_SECRET,
    timeoutMs: env.MEDIA_RESULT_TIMEOUT_MS,
  })

  const deps: ProcessDeps = {
    deliver: (result) => resultClient.deliver(result),
    store: createQuarantineStore({
      endpoint: env.R2_PRIVATE_ENDPOINT,
      region: env.R2_PRIVATE_REGION,
      bucket: env.R2_UPLOAD_QUARANTINE_BUCKET,
      accessKeyId: env.R2_WORKER_ACCESS_KEY_ID,
      secretAccessKey: env.R2_WORKER_SECRET_ACCESS_KEY,
    }),
    scanner,
    sandbox: (input) => runImageSandbox(input).then((run) => run.result),
    // Pinned to the configured endpoint: a preview PUT cannot leave it.
    previewOrigins: [new URL(env.R2_PRIVATE_ENDPOINT).origin],
  }

  const runtime = startMediaWorker(env, deps)

  // The mesh pipeline is optional per deployment; when it is configured, a
  // pipeline that cannot report or cannot isolate must not start at all.
  let meshRuntime: ReturnType<typeof startMeshWorker> | null = null
  let parserVersion: string | null = null
  if (env.QUOTE_REDIS_URL) {
    try {
      // A real isolation probe in `runsc` mode: a tetrahedron travels through
      // the authenticated runner, gVisor and the parser before the worker
      // accepts a job (item 2568). Importability alone is not isolation.
      parserVersion = await probeMeshSandbox({
        mode: env.PARSER_SANDBOX_MODE,
        pythonPath: env.PARSER_PYTHON,
        runnerUrl: env.PARSER_RUNNER_URL,
        runnerSecret: env.PARSER_RUNNER_SECRET,
      })
    } catch (error) {
      logEvent("error", "boot.parser_isolation_unavailable", {
        mode: env.PARSER_SANDBOX_MODE,
        code: error instanceof Error ? error.name : "unknown",
      })
      await runtime.close()
      process.exitCode = 1
      return
    }

    const resultClient = createQuoteResultClient({
      url: env.QUOTE_RESULT_URL!,
      keyId: env.QUOTE_RESULT_KEY_ID!,
      secret: env.QUOTE_RESULT_SECRET!,
      timeoutMs: env.MEDIA_RESULT_TIMEOUT_MS,
    })
    const failureClient = createQuoteFailureClient({
      url: env.QUOTE_FAILURE_URL!,
      keyId: env.QUOTE_FAILURE_KEY_ID!,
      secret: env.QUOTE_FAILURE_SECRET!,
      timeoutMs: env.MEDIA_RESULT_TIMEOUT_MS,
    })

    const meshDeps: MeshProcessDeps = {
      // The same read-only quarantine credential the image pipeline uses.
      store: deps.store,
      sandbox: (input, context) =>
        runMeshSandbox(input, context, {
          mode: env.PARSER_SANDBOX_MODE,
          pythonPath: env.PARSER_PYTHON,
          runnerUrl: env.PARSER_RUNNER_URL,
          runnerSecret: env.PARSER_RUNNER_SECRET,
          wallTimeMs: env.PARSER_TIMEOUT_MS,
        }),
      deliverResult: (result) => resultClient.deliver(result),
      reportFailure: (failure) => failureClient.report(failure),
    }

    meshRuntime = startMeshWorker(env, meshDeps)
  }

  logEvent("info", "worker.ready", {
    queue: env.QUEUE_NAME,
    concurrency: env.WORKER_CONCURRENCY,
    node_env: env.NODE_ENV,
    // The key id, never the secret: it is what Medusa's keyring is looked up by.
    result_key_id: env.MEDIA_RESULT_KEY_ID,
    mesh: meshRuntime !== null,
    parser_version: parserVersion,
    parser_sandbox_mode: meshRuntime ? env.PARSER_SANDBOX_MODE : null,
  })

  let shuttingDown = false
  const shutdown = async (signal: string) => {
    if (shuttingDown) return
    shuttingDown = true
    logEvent("info", "worker.stopping", { signal })
    const forced = setTimeout(() => {
      logEvent("error", "worker.shutdown_timeout")
      process.exit(1)
    }, 15_000)
    forced.unref()
    try {
      await runtime.close()
      if (meshRuntime) await meshRuntime.close()
      logEvent("info", "worker.stopped")
      process.exit(0)
    } catch {
      process.exit(1)
    }
  }

  process.on("SIGTERM", () => void shutdown("SIGTERM"))
  process.on("SIGINT", () => void shutdown("SIGINT"))
  process.on("unhandledRejection", () => {
    logEvent("error", "process.unhandled_rejection")
  })
  process.on("uncaughtException", (error) => {
    logEvent("error", "process.uncaught_exception", { error_name: error.name })
    process.exit(1)
  })
}

void main()
