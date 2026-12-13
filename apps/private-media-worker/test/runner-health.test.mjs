// The health payload is the only channel the app box has into the sandbox: the
// sandbox runs no container, so a full root filesystem there breaks every parse
// while every container on the app box stays healthy. These cases pin the
// number the doctor reads, the formula it must match, and the case where the
// engine cannot report it.
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { test } from "node:test"

import { diskPercent, diskSummary } from "../src/sandbox/runner.ts"

test("the runner reports the filesystem its bundle lives on", async () => {
  const disk = await diskSummary(tmpdir())
  assert.ok(disk, "statfs answers for a directory that exists")
  assert.ok(disk.total_bytes > 0, "a mounted filesystem has a total size")
  assert.ok(disk.free_bytes >= 0)
  assert.ok(disk.free_bytes <= disk.total_bytes, "free space cannot exceed the filesystem")
  assert.ok(Number.isInteger(disk.percent), "the doctor compares an integer, not a float")
  assert.ok(disk.percent >= 0 && disk.percent <= 100)
})

// The app box judges its own disk with `df -P /`, so the sandbox's number has to
// be the same measurement: used / (used + avail), reserved blocks excluded, and
// rounded up (df's 13.2 % prints as 14 %). A percentage derived from
// (total - free) / total would read ~4 points lower on ext4's 5 % reserve and
// cross the threshold a day late.
test("the percentage is df's Use%, not a share of the raw filesystem", () => {
  // 100 blocks: 20 free to root, 15 to everyone else — 85 % of what a non-root
  // writer can reach is already in use.
  assert.equal(diskPercent({ blocks: 100, bfree: 20, bavail: 15 }), 85)
  // The same filesystem judged as (total - free) / total would say 85 too only
  // by coincidence; these numbers separate the two formulas.
  assert.equal(diskPercent({ blocks: 100, bfree: 50, bavail: 40 }), Math.ceil((50 * 100) / 90))
  assert.equal(diskPercent({ blocks: 100, bfree: 100, bavail: 100 }), 0, "an empty disk is 0 %, never 1")
  assert.equal(diskPercent({ blocks: 100, bfree: 0, bavail: 0 }), 100, "a full disk is 100 %, never 101")
})

test("a path the engine cannot stat reports nothing instead of failing health", async () => {
  assert.equal(await diskSummary("/nonexistent/forma-sandbox-probe"), null)
})
