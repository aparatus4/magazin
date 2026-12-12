import assert from "node:assert/strict"
import { mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import sharp from "sharp"

import {
  SandboxError,
  childEnvironment,
  probeImageSandbox,
  resolveDecoderEntry,
  runImageSandbox,
} from "../src/sandbox/adapter.ts"

const jpeg = (width = 48, height = 24) =>
  sharp({ create: { width, height, channels: 3, background: "#204060" } }).jpeg().toBuffer()

const codeOf = async (promise) => {
  try {
    await promise
    return null
  } catch (error) {
    return error instanceof SandboxError ? error.code : `UNEXPECTED:${error?.name ?? "unknown"}`
  }
}

test("the decoder entry resolves in the source layout", async () => {
  const entry = await resolveDecoderEntry()
  assert.ok(entry.endsWith("image-normalizer.ts") || entry.endsWith("image-normalizer.js"), entry)
})

test("a real image round-trips through the isolated child", async () => {
  const input = await jpeg(48, 24)
  const run = await runImageSandbox(input)
  assert.equal(run.result.source.format, "jpeg")
  assert.equal(run.result.source.width, 48)
  assert.equal(run.result.previewMeta.width, 48)
  assert.equal(run.result.previewMeta.height, 24)
  assert.equal(run.result.previewMeta.format, "webp")

  const meta = await sharp(run.result.preview).metadata()
  assert.equal(meta.format, "webp")
  assert.equal(meta.exif, undefined)
})

test("the child environment is an allowlist, not a copy of the supervisor's env", () => {
  const canary = "CANARY_SECRET_VALUE"
  process.env.R2_WORKER_SECRET_ACCESS_KEY = canary
  process.env.CLAMAV_HOST = "10.1.2.3"
  process.env.MEDUSA_BACKEND_URL = "https://internal.example"
  try {
    const env = childEnvironment("/tmp/example")
    assert.deepEqual(Object.keys(env).sort(), ["HOME", "LANG", "NODE_ENV", "PATH", "TMPDIR"])
    assert.ok(!Object.values(env).includes(canary))
    assert.equal(env.HOME, "/tmp/example")
    assert.equal(env.TMPDIR, "/tmp/example")
  } finally {
    delete process.env.R2_WORKER_SECRET_ACCESS_KEY
    delete process.env.CLAMAV_HOST
    delete process.env.MEDUSA_BACKEND_URL
  }
})

test("a decoder failure is reported as its code, not a crash", async () => {
  assert.equal(await codeOf(runImageSandbox(Buffer.from("plain text"))), "E_MAGIC")
})

test("the wall-clock budget kills a slow decoder", async () => {
  const input = await jpeg(10, 10)
  assert.equal(await codeOf(runImageSandbox(input, { wallTimeMs: 1 })), "E_TIMEOUT")
})

test("the temporary directory is removed on success and on failure", async () => {
  const root = await mkdtemp(join(tmpdir(), "forma-media-test-"))
  try {
    await runImageSandbox(await jpeg(16, 16), { tmpRoot: root })
    assert.deepEqual(await readdir(root), [])

    await codeOf(runImageSandbox(Buffer.from("nope"), { tmpRoot: root }))
    assert.deepEqual(await readdir(root), [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("the boot probe succeeds with a real image", async () => {
  await probeImageSandbox()
})
