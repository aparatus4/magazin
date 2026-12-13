// The health payload is the only channel the app box has into the sandbox: the
// sandbox runs no container, so a full root filesystem there breaks every parse
// while every container on the app box stays healthy. These two cases pin the
// number the doctor reads and the case where the engine cannot report it.
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { test } from "node:test"

import { diskSummary } from "../src/sandbox/runner.ts"

test("the runner reports the filesystem its bundle lives on", async () => {
  const disk = await diskSummary(tmpdir())
  assert.ok(disk, "statfs answers for a directory that exists")
  assert.ok(disk.total_bytes > 0, "a mounted filesystem has a total size")
  assert.ok(disk.free_bytes >= 0)
  assert.ok(disk.free_bytes <= disk.total_bytes, "free space cannot exceed the filesystem")
})

test("a path the engine cannot stat reports nothing instead of failing health", async () => {
  assert.equal(await diskSummary("/nonexistent/forma-sandbox-probe"), null)
})
