import { WorkerEnvError, getWorkerEnv } from "./env.ts"
import { startMediaWorker } from "./consumer.ts"
import type { ProcessDeps } from "./consumer.ts"
import { logEvent } from "./log.ts"
import { createQuarantineStore } from "./quarantine-store.ts"
import { createResultClient } from "./result-client.ts"
import { probeImageSandbox, runImageSandbox } from "./sandbox/adapter.ts"
import { createClamdScanner } from "./scanner.ts"

/**
 * Supervisor entry point.
 *
 * Boot order is deliberate and fail-closed:
 *   1. configuration validates (no value is ever logged),
 *   2. clamd answers PING — a worker that cannot scan must not accept files,
 *   3. the decoder runs a real 1x1 image through its sandbox,
 *   4. only then does the queue consumer start.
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

  logEvent("info", "worker.ready", {
    queue: env.QUEUE_NAME,
    concurrency: env.WORKER_CONCURRENCY,
    node_env: env.NODE_ENV,
    // The key id, never the secret: it is what Medusa's keyring is looked up by.
    result_key_id: env.MEDIA_RESULT_KEY_ID,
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
