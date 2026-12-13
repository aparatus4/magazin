#!/usr/bin/env node
/**
 * Deployment gate: validates the CMS environment the way a **production
 * server** will, and refuses to call a non-deployable configuration fine.
 *
 * `next build` relaxes the deployment rules on purpose — a build holds no
 * deployment configuration and nothing it reads is baked into the output
 * (D-88) — but `next start` does not, and this script is the same strict parse
 * the server performs. It exists because the relaxed build is only honest when
 * something else still refuses a real deployment with a placeholder secret or
 * an http origin; the storefront has carried the identical gate since Phase 2.
 *
 * Run it where the CMS would be released, not in CI: a CI build has no
 * deployment configuration, so a strict parse there could only ever fail.
 *
 * Note what a misconfigured CMS looks like: `next start` boots, `/` answers 200
 * (it is a plain static shell that never loads the Payload config) and every
 * Payload route answers 500 on its first request. A healthcheck pointed at `/`
 * therefore calls a broken CMS healthy, which is why the check has to be a
 * gate and not a probe.
 *
 * Usage:
 *   pnpm --filter @forma/cms verify:env
 *
 * Exits 0 when the configuration is deployable, 1 when it is not, 2 when the
 * schema cannot be loaded. Variables and reasons are named; values never are.
 */
import { CmsEnvValidationError, parseCmsEnv } from "../src/lib/env.ts"

try {
  // `runtime` explicitly: this gate must never inherit the build relaxation if
  // it is run inside a build shell that exports NEXT_PHASE. `assumeProduction`
  // because a bare node process has no NODE_ENV, and a gate that silently
  // validated this environment as development would pass every placeholder.
  const env = parseCmsEnv(process.env, { mode: "runtime", assumeProduction: true })

  console.log("FORMA CMS environment — runtime")
  console.log(`  Public origin  : ${env.CMS_PUBLIC_URL}`)
  console.log(`  Database host  : ${new URL(env.DATABASE_URL).hostname}`)
  console.log(`  Revalidation   : ${env.STOREFRONT_REVALIDATE_URL ?? "disabled (no storefront origin)"}`)
  console.log("\nPASS: environment is deployable.")
} catch (error) {
  if (error instanceof CmsEnvValidationError) {
    console.error(`verify-env: ${error.message}`)
    process.exit(1)
  }

  console.error(`verify-env: ${error.message}`)
  process.exit(2)
}
