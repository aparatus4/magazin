#!/usr/bin/env node
/**
 * Source-shaped security invariants (PLAN.md §8.7.2 I1/I2/I3/I6/I9/I12,
 * §8.7.4 V4, §8.7.5 "CI MUST fail on check-invariants.sh").
 *
 * These are the invariants that no single package's test suite can see, because
 * they are properties of the whole tree: which module is allowed to write a
 * status, which module is allowed to mint a signed URL, what a private route has
 * to prove before it reads bytes. Each one is stated in the plan as a rule with
 * an enforcement point, and each is checked here by reading the source.
 *
 * The checks are deliberately source-shaped rather than behavioural. A behaviour
 * test can only prove the paths it exercises; these rules are about the paths
 * nobody wrote yet — the route a future session adds without a guard, the status
 * write that lands in a workflow instead of a module service. Where a behaviour
 * test does exist (the IDOR matrix, the route-hardening sweep, the header gate)
 * it runs elsewhere and is not duplicated here.
 *
 * What each check is, and what it can and cannot see:
 *
 *   I3  every write that sets `status` is (a) inside a custom-module service,
 *       (b) conditional on the status it read, and (c) marked
 *       `// @transition: status CAS`. Verifier fixtures under `src/scripts/`
 *       are exempt by name: they build scenarios by poking state, which is the
 *       one place a direct write is the point.
 *   I9  `getSignedUrl` is minted in exactly the allowlisted storage modules, and
 *       never in the storefront or the worker.
 *   I6  no object key interpolates a customer-supplied filename.
 *   I2  every private-asset route reads a fresh customer session, an allowlisted
 *       module, and answers `no-store`.
 *   I1  no `NEXT_PUBLIC_*` name carries a secret-shaped word.
 *   I12 the storefront never reaches the admin surface.
 *   Webhook signature verification is never disabled by a zero tolerance.
 *   Parser caps are pinned to the numbers the plan's decisions fixed (D-40,
 *   D-59): changing one is a decision with a §11 row, not an edit.
 *
 * Exit codes: 0 every invariant holds, 1 a violation, 2 the tree could not be
 * read.
 *
 * Usage:
 *   node scripts/security/check-invariants.mjs
 *   node scripts/security/check-invariants.mjs --root <repo-root>
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = resolve(here, "../..");

const parseArgs = (argv) => {
  let root = DEFAULT_ROOT;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--root") root = resolve(argv[(i += 1)]);
    else if (arg === "--help" || arg === "-h") {
      console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("*/")[0]);
      process.exit(0);
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  return { root };
};

/* ------------------------------------------------------------------------- *
 * Reading helpers
 * ------------------------------------------------------------------------- */

const fromRoot = (root, path) => relative(root, path).split(sep).join("/");

function walk(dir, predicate, out = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === ".git" || entry.name === ".next") {
      continue;
    }
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, predicate, out);
    else if (predicate(full)) out.push(full);
  }
  return out;
}

const isTs = (file) => extname(file) === ".ts" || extname(file) === ".tsx";

/** Remove `//` and block comments, keeping strings — and therefore keeping the
 *  line numbers a finding is reported at. */
function stripComments(source) {
  let out = "";
  let i = 0;
  let state = "code";
  let quote = "";
  while (i < source.length) {
    const c = source[i];
    const n = source[i + 1];
    if (state === "code") {
      if (c === "/" && n === "/") { state = "line"; i += 2; continue; }
      if (c === "/" && n === "*") { state = "block"; i += 2; continue; }
      if (c === '"' || c === "'" || c === "`") { state = "string"; quote = c; out += c; i += 1; continue; }
      out += c; i += 1; continue;
    }
    if (state === "line") { if (c === "\n") { out += "\n"; state = "code"; } i += 1; continue; }
    if (state === "block") {
      if (c === "*" && n === "/") { state = "code"; i += 2; continue; }
      if (c === "\n") out += "\n";
      i += 1; continue;
    }
    if (c === "\\") { out += c + (n ?? ""); i += 2; continue; }
    if (c === quote) { out += c; state = "code"; i += 1; continue; }
    out += c; i += 1;
  }
  return out;
}

const OPENERS = { "(": ")", "[": "]", "{": "}" };

/** Index of the bracket matching the one at `start`, or -1. */
function matchingBracket(source, start) {
  const open = source[start];
  const close = OPENERS[open];
  if (!close) return -1;
  let depth = 0;
  let i = start;
  let quote = null;
  while (i < source.length) {
    const c = source[i];
    if (quote) {
      if (c === "\\") { i += 2; continue; }
      if (c === quote) quote = null;
      i += 1; continue;
    }
    if (c === '"' || c === "'" || c === "`") { quote = c; i += 1; continue; }
    if (c === open) depth += 1;
    else if (c === close) { depth -= 1; if (depth === 0) return i; }
    i += 1;
  }
  return -1;
}

/** The top-level comma-separated arguments of a call whose `(` is at index 0. */
function callArguments(call) {
  const args = [];
  let depth = 0;
  let quote = null;
  let start = 1;
  for (let i = 1; i < call.length; i += 1) {
    const c = call[i];
    if (quote) {
      if (c === "\\") { i += 1; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") { quote = c; continue; }
    if (OPENERS[c]) depth += 1;
    else if (c === ")" || c === "]" || c === "}") depth -= 1;
    else if (c === "," && depth === 0) { args.push(call.slice(start, i)); start = i + 1; }
  }
  args.push(call.slice(start, -1));
  return args;
}

const lineAt = (source, index) => source.slice(0, index).split("\n").length;
const squash = (text) => text.replace(/\s+/g, " ").trim();

/* ------------------------------------------------------------------------- *
 * I3 — every status write is a marked CAS inside a module service
 * ------------------------------------------------------------------------- */

/** Files allowed to build a scenario by writing state directly. */
const STATUS_FIXTURE = /^apps\/medusa\/src\/scripts\/verify-[^/]+\.ts$/;
const MODULE_SERVICE = /^apps\/medusa\/src\/modules\/[^/]+\/service\.ts$/;

function checkStatusWrites(root, report) {
  const files = walk(join(root, "apps/medusa/src"), isTs);
  const writers = new Set();
  let writes = 0;

  for (const file of files) {
    const rel = fromRoot(root, file);
    const raw = readFileSync(file, "utf8");
    const source = stripComments(raw);
    const rawLines = raw.split("\n");
    const isFixture = STATUS_FIXTURE.test(rel);
    const isService = MODULE_SERVICE.test(rel);

    // The custom modules use `manager.nativeUpdate(entity, criteria, patch)`.
    let index = -1;
    while ((index = source.indexOf("nativeUpdate(", index + 1)) !== -1) {
      const openAt = index + "nativeUpdate".length;
      const end = matchingBracket(source, openAt);
      if (end === -1) continue;
      const args = callArguments(source.slice(openAt, end + 1));
      const patch = args[2] ?? "";
      if (!/\bstatus\s*:/.test(patch)) continue;

      writes += 1;
      writers.add(rel);
      const line = lineAt(source, index);
      if (!isService && !isFixture) {
        report.fail(
          `${rel}:${line} writes \`status\` outside a custom-module service — API routes, workflows, subscribers and jobs must go through the module's transition method (I3)`,
        );
        continue;
      }
      if (isFixture) continue;

      const criteria = args[1] ?? "";
      if (!/\bstatus\s*:/.test(criteria)) {
        report.fail(
          `${rel}:${line} sets \`status\` with no status predicate in its criteria — that is a lost update, not a compare-and-set (I3)`,
        );
      }
      const before = rawLines.slice(Math.max(0, line - 5), line - 1).join("\n");
      if (!before.includes("@transition: status CAS")) {
        report.fail(
          `${rel}:${line} status CAS is missing the \`// @transition: status CAS\` marker — the marker is how a reviewer finds every legal status writer (I3)`,
        );
      }
    }

    // Knex-shaped writes: legal only in the verifier fixtures.
    if (!isFixture) {
      for (const match of source.matchAll(/\.update\(\s*\{/g)) {
        const patch = source.slice(match.index, match.index + 400);
        if (!/\bstatus\s*:/.test(patch)) continue;
        report.fail(
          `${rel}:${lineAt(source, match.index)} writes \`status\` through a knex update — only the module service's CAS may write status (I3)`,
        );
      }
    }
  }

  if (writes === 0) {
    report.fail("no status writes found at all — the I3 check would certify nothing");
    return;
  }
  report.pass(
    `status writes are marked CAS inside module services (${writes} writes across ${writers.size} files)`,
  );
}

/* ------------------------------------------------------------------------- *
 * I9 — signed URLs are minted in the storage modules only
 * ------------------------------------------------------------------------- */

const SIGNER_ALLOWLIST = new Set([
  "apps/medusa/src/lib/media/download-signer.ts",
  "apps/medusa/src/lib/media/storage.ts",
]);

function checkSignerConfinement(root, report) {
  const scanned = [
    ...walk(join(root, "apps/medusa/src"), isTs),
    ...walk(join(root, "apps/storefront/src"), (f) => isTs(f) || extname(f) === ".mjs"),
    ...walk(join(root, "apps/private-media-worker/src"), isTs),
  ];
  const offenders = [];
  let allowlisted = 0;

  for (const file of scanned) {
    const rel = fromRoot(root, file);
    const source = stripComments(readFileSync(file, "utf8"));
    if (!/\bgetSignedUrl\s*\(/.test(source)) continue;
    if (SIGNER_ALLOWLIST.has(rel)) allowlisted += 1;
    else offenders.push(`${rel}:${lineAt(source, source.indexOf("getSignedUrl"))}`);
  }

  if (allowlisted !== SIGNER_ALLOWLIST.size) {
    const found = new Set(
      scanned
        .map((file) => fromRoot(root, file))
        .filter((rel) => SIGNER_ALLOWLIST.has(rel)),
    );
    for (const rel of SIGNER_ALLOWLIST) {
      if (!found.has(rel)) {
        report.fail(`the allowlisted signer ${rel} no longer mints a signed URL — update the allowlist instead of leaving it stale (I9)`);
      }
    }
  }
  for (const offender of offenders) {
    report.fail(`${offender} mints a signed URL outside the storage modules — a presigned URL is a credential (I9)`);
  }
  if (offenders.length === 0) {
    report.pass(`signed URLs are minted only in the allowlisted storage modules (${allowlisted} files)`);
  }
}

/* ------------------------------------------------------------------------- *
 * I6 — object keys are server-generated, never a customer filename
 * ------------------------------------------------------------------------- */

/** A key field interpolating a name that came from the uploader. The plan's
 *  rule is that the key is opaque and derived from ids plus a nonce, so any
 *  `filename` inside a key is a finding. */
const FILENAME_IN_KEY =
  /\b(?:Key|key)\s*:\s*[`'"][^`'"]*\$\{[^}]*\b(?:[A-Za-z_]*[Ff]ile[Nn]ame|[Oo]riginal[Nn]ame|[Ff]ilename)\b/;

function checkObjectKeys(root, report) {
  let keys = 0;
  const problems = [];
  for (const file of walk(join(root, "apps/medusa/src"), isTs)) {
    const source = stripComments(readFileSync(file, "utf8"));
    for (const match of source.matchAll(/\b[Kk]ey\s*:\s*[`'"]/g)) {
      keys += 1;
      const snippet = source.slice(match.index, match.index + 220);
      if (FILENAME_IN_KEY.test(snippet)) {
        problems.push(
          `${fromRoot(root, file)}:${lineAt(source, match.index)} builds an object key from a customer filename — keys are server-generated and opaque (I6)`,
        );
      }
    }
  }
  for (const problem of problems) report.fail(problem);
  if (problems.length === 0) {
    report.pass(`object keys never interpolate a customer filename (${keys} key literals scanned)`);
  }
}

/* ------------------------------------------------------------------------- *
 * I2 — the private asset resolver authorizes before it reads
 * ------------------------------------------------------------------------- */

function checkPrivateResolver(root, report) {
  const dir = join(root, "apps/storefront/src/app/api/private");
  const routes = walk(dir, (file) => file.endsWith("/route.ts") || file.endsWith("\\route.ts"));
  if (routes.length === 0) {
    report.fail("no private-asset route found under apps/storefront/src/app/api/private — the I2 check would certify nothing");
    return;
  }
  const problems = [];
  for (const file of routes) {
    const rel = fromRoot(root, file);
    const source = stripComments(readFileSync(file, "utf8"));
    // A fresh session read per request: the URL is never the authorization.
    if (!/\bgetCustomerSession\s*\(/.test(source)) {
      problems.push(`${rel} never reads a customer session — the URL would be the authorization (I2)`);
    }
    // The module segment is an allowlist, not a free-form upstream path.
    if (!/\bisPrivateAssetModule\s*\(/.test(source)) {
      problems.push(`${rel} does not put the module segment through the allowlist (I2)`);
    }
    // A private byte never enters a shared cache.
    if (!/no-store/.test(source)) {
      problems.push(`${rel} does not answer with a \`no-store\` cache policy (I2)`);
    }
  }
  for (const problem of problems) report.fail(problem);
  if (problems.length === 0) {
    report.pass(`private-asset routes read a fresh session, use the module allowlist and answer no-store (${routes.length} routes)`);
  }
}

/* ------------------------------------------------------------------------- *
 * I1 — no secret-shaped name in public env
 * ------------------------------------------------------------------------- */

const PUBLIC_SECRET_NAME = /NEXT_PUBLIC_[A-Za-z0-9_]*(SECRET|PRIVATE|TOKEN|PASSWORD|CREDENTIAL|R2_|STRIPE_SK|ADMIN_KEY)/i;

function checkPublicEnv(root, report) {
  const targets = [
    join(root, "apps/storefront/.env.example"),
    join(root, "deploy/.env.example"),
    ...walk(join(root, "apps/storefront/src"), (f) => isTs(f) || extname(f) === ".mjs"),
  ];
  const problems = [];
  let names = 0;
  for (const file of targets) {
    let source;
    try {
      source = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const rel = fromRoot(root, file);
    const lines = source.split("\n");
    for (const [index, line] of lines.entries()) {
      // A comment documenting the rule is not a variable.
      if (/^\s*(#|\/\/|\*)/.test(line)) continue;
      for (const match of line.matchAll(/NEXT_PUBLIC_[A-Za-z0-9_]+/g)) {
        names += 1;
        if (PUBLIC_SECRET_NAME.test(match[0])) {
          problems.push(`${rel}:${index + 1} publishes \`${match[0]}\` — a NEXT_PUBLIC_ value ships to the browser (I1)`);
        }
      }
    }
  }
  for (const problem of problems) report.fail(problem);
  if (problems.length === 0) {
    report.pass(`no secret-shaped name among ${names} public env references (I1)`);
  }
}

/* ------------------------------------------------------------------------- *
 * I12 — the storefront never reaches the admin surface
 * ------------------------------------------------------------------------- */

const ADMIN_SURFACE = /(\/admin\/(?:custom|users|auth)|ADMIN_BACKEND_URL|MEDUSA_ADMIN|ADMIN_TOKEN)/;

function checkAdminSurface(root, report) {
  const files = walk(join(root, "apps/storefront/src"), (f) => isTs(f) || extname(f) === ".mjs");
  const problems = [];
  for (const file of files) {
    const rel = fromRoot(root, file);
    const source = stripComments(readFileSync(file, "utf8"));
    for (const match of source.matchAll(new RegExp(ADMIN_SURFACE.source, "g"))) {
      problems.push(
        `${rel}:${lineAt(source, match.index)} names the admin surface (\`${match[0]}\`) — the storefront never calls Admin API and admin tokens never leave Medusa (I12)`,
      );
    }
  }
  for (const problem of problems) report.fail(problem);
  if (problems.length === 0) {
    report.pass(`the storefront never names the admin surface (${files.length} files scanned)`);
  }
}

/* ------------------------------------------------------------------------- *
 * Webhook signatures are never verified with a zero tolerance
 * ------------------------------------------------------------------------- */

function checkWebhookTolerance(root, report) {
  const problems = [];
  for (const file of walk(join(root, "apps/medusa/src"), isTs)) {
    const source = stripComments(readFileSync(file, "utf8"));
    for (const match of source.matchAll(/constructEvent(?:Async)?\s*\(/g)) {
      const openAt = match.index + match[0].length - 1;
      const end = matchingBracket(source, openAt);
      if (end === -1) continue;
      const args = callArguments(source.slice(openAt, end + 1));
      const tolerance = args[3];
      if (tolerance !== undefined && /^\s*0\s*$/.test(tolerance)) {
        problems.push(
          `${fromRoot(root, file)}:${lineAt(source, match.index)} verifies a webhook with a 0 ms tolerance — that disables the replay window (Stripe R-5)`,
        );
      }
    }
  }
  for (const problem of problems) report.fail(problem);
  if (problems.length === 0) {
    report.pass("no webhook is verified with a disabled tolerance window");
  }
}

/* ------------------------------------------------------------------------- *
 * Parser caps stay at the numbers the decisions fixed
 * ------------------------------------------------------------------------- */

const PINNED_PARSER_CAPS = {
  MAX_TRIANGLES: 750_000, // D-40
  XML_MAX_ELEMENTS: 600_000, // D-59, measured: 600k elements = 958 MiB peak
};

function checkParserCaps(root, report) {
  const rel = "apps/private-media-worker/parser/src/forma_mesh_parser/limits.py";
  let source;
  try {
    source = readFileSync(join(root, rel), "utf8");
  } catch (error) {
    report.fail(`${rel} cannot be read (${error?.message ?? error}) — the parser caps are unpinned`);
    return;
  }
  const problems = [];
  for (const [name, expected] of Object.entries(PINNED_PARSER_CAPS)) {
    const match = new RegExp(`^${name}\\s*=\\s*([0-9_]+)`, "m").exec(source);
    if (!match) {
      problems.push(`${rel} no longer defines ${name} — the pinned cap is gone`);
      continue;
    }
    const actual = Number(match[1].replace(/_/g, ""));
    if (actual !== expected) {
      problems.push(
        `${rel} ${name} = ${actual}, pinned at ${expected} — a cap change is a decision (§11 row) plus an update here, never an edit`,
      );
    }
  }
  for (const problem of problems) report.fail(problem);
  if (problems.length === 0) {
    report.pass(`parser caps are pinned (${Object.keys(PINNED_PARSER_CAPS).join(", ")})`);
  }
}

/* ------------------------------------------------------------------------- *
 * Main
 * ------------------------------------------------------------------------- */

function main() {
  const { root } = parseArgs(process.argv.slice(2));
  try {
    statSync(join(root, "apps/medusa/src"));
  } catch {
    console.error(`FAIL ${root} does not look like the FORMA repo (no apps/medusa/src)`);
    process.exit(2);
  }

  const failures = [];
  const passes = [];
  const report = {
    pass: (message) => passes.push(message),
    fail: (message) => failures.push(message),
  };

  for (const check of [
    checkStatusWrites,
    checkSignerConfinement,
    checkObjectKeys,
    checkPrivateResolver,
    checkPublicEnv,
    checkAdminSurface,
    checkWebhookTolerance,
    checkParserCaps,
  ]) {
    try {
      check(root, report);
    } catch (error) {
      failures.push(`${check.name} could not run: ${error?.message ?? error}`);
    }
  }

  for (const message of passes) console.log(`ok   ${message}`);
  for (const message of failures) console.error(`FAIL ${message}`);

  if (failures.length > 0) {
    console.error(`\n${failures.length} security-invariant violation(s).`);
    console.error(
      "Each one names the invariant in parentheses; the rule and its enforcement point are in PLAN.md §8.7.2.",
    );
    process.exit(1);
  }
}

try {
  main();
} catch (error) {
  console.error(`FAIL invariants could not run: ${error?.message ?? error}`);
  process.exit(2);
}
