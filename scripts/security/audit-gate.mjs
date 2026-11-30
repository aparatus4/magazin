#!/usr/bin/env node
/**
 * Production dependency audit gate.
 *
 * Fails the build on critical/high production findings unless an advisory is
 * listed in scripts/security/audit-exceptions.json with a reason and an expiry
 * date. Moderate/low findings are reported but do not fail the gate.
 *
 * Usage:
 *   node scripts/security/audit-gate.mjs                 # run `pnpm audit --prod`
 *   node scripts/security/audit-gate.mjs --input f.json  # evaluate a saved report
 *   node scripts/security/audit-gate.mjs --fail-on moderate
 *   node scripts/security/audit-gate.mjs --json          # machine-readable output
 *
 * Exit codes: 0 pass, 1 policy failure, 2 the audit could not be evaluated.
 *
 * Never prints environment values. Audit metadata is public advisory data and
 * the lockfile is committed, so no secrets are involved.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../..");
const EXCEPTIONS_PATH = resolve(here, "audit-exceptions.json");
const SEVERITY_ORDER = ["info", "low", "moderate", "high", "critical"];

const parseArgs = (argv) => {
  const options = {
    input: null,
    failOn: "high",
    json: false,
    exceptions: EXCEPTIONS_PATH,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--input") options.input = resolve(argv[(i += 1)]);
    else if (arg === "--fail-on") options.failOn = argv[(i += 1)];
    else if (arg === "--exceptions")
      options.exceptions = resolve(argv[(i += 1)]);
    else if (arg === "--json") options.json = true;
    else if (arg === "--help" || arg === "-h") {
      console.log(
        readFileSync(fileURLToPath(import.meta.url), "utf8").split("*/")[0],
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!SEVERITY_ORDER.includes(options.failOn)) {
    throw new Error(`--fail-on must be one of: ${SEVERITY_ORDER.join(", ")}`);
  }
  return options;
};

/**
 * pnpm writes progress output alongside the JSON, including bare control
 * characters that make JSON.parse throw. Strip them before parsing.
 */
const parseAuditJson = (raw) => {
  const cleaned = raw.replace(/[\u0000-\u0008\u000b-\u001f]/g, "");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end === -1) {
    throw new Error("Audit output did not contain a JSON object");
  }
  return JSON.parse(cleaned.slice(start, end + 1));
};

const runAudit = () => {
  const result = spawnSync("pnpm", ["audit", "--prod", "--json"], {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) {
    throw new Error(`Could not run pnpm audit: ${result.error.message}`);
  }
  // `pnpm audit` exits non-zero when it finds advisories, so the JSON body is
  // the source of truth, not the exit status.
  return parseAuditJson(result.stdout ?? "");
};

const loadExceptions = (path) => {
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { advisories: [] };
    throw error;
  }
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed.advisories)) {
    throw new Error(`${path} must contain an "advisories" array`);
  }
  for (const entry of parsed.advisories) {
    for (const field of ["id", "module", "severity", "reason", "expires"]) {
      if (typeof entry[field] !== "string" || entry[field].trim() === "") {
        throw new Error(
          `${path}: exception entries need a non-empty "${field}"`,
        );
      }
    }
    if (!SEVERITY_ORDER.includes(entry.severity)) {
      throw new Error(
        `${path}: ${entry.id} has an unknown severity "${entry.severity}"`,
      );
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.expires)) {
      throw new Error(`${path}: ${entry.id} needs "expires" as YYYY-MM-DD`);
    }
  }
  return parsed;
};

const rank = (severity) => SEVERITY_ORDER.indexOf(severity);
const isAtLeast = (severity, threshold) => rank(severity) >= rank(threshold);

const main = () => {
  const options = parseArgs(process.argv.slice(2));
  const report = options.input
    ? parseAuditJson(readFileSync(options.input, "utf8"))
    : runAudit();
  const exceptions = loadExceptions(options.exceptions);

  const advisories = Object.values(report.advisories ?? {});
  const today = new Date().toISOString().slice(0, 10);

  const findings = advisories
    .map((advisory) => {
      const exception = exceptions.advisories.find(
        (entry) =>
          (entry.id === advisory.github_advisory_id ||
            entry.id === String(advisory.id)) &&
          entry.module === advisory.module_name,
      );
      const expired = exception ? exception.expires < today : false;
      const paths = (advisory.findings ?? []).reduce(
        (total, finding) => total + (finding.paths?.length ?? 0),
        0,
      );
      return {
        id: advisory.github_advisory_id ?? String(advisory.id),
        module: advisory.module_name,
        severity: advisory.severity,
        title: advisory.title,
        patched: advisory.patched_versions ?? "",
        paths,
        exception: exception ? { ...exception, expired } : null,
      };
    })
    .sort(
      (a, b) =>
        rank(b.severity) - rank(a.severity) || a.module.localeCompare(b.module),
    );

  const counts = { critical: 0, high: 0, moderate: 0, low: 0, info: 0 };
  for (const finding of findings)
    counts[finding.severity] = (counts[finding.severity] ?? 0) + 1;

  const blocking = findings.filter(
    (finding) =>
      isAtLeast(finding.severity, options.failOn) &&
      (!finding.exception || finding.exception.expired),
  );
  const expiredExceptions = findings.filter(
    (finding) => finding.exception?.expired,
  );
  const staleExceptions = exceptions.advisories.filter(
    (entry) =>
      !findings.some(
        (finding) => finding.id === entry.id && finding.module === entry.module,
      ),
  );

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          ok: blocking.length === 0,
          failOn: options.failOn,
          counts,
          audit: report.metadata?.vulnerabilities ?? null,
          blocking: blocking.map(({ exception, ...rest }) => rest),
          expiredExceptions,
          staleExceptions,
          findings,
        },
        null,
        2,
      ),
    );
  } else {
    console.log("FORMA production dependency audit gate");
    console.log(`Fail threshold: ${options.failOn} and above`);
    console.log(
      `Findings: ${counts.critical} critical, ${counts.high} high, ` +
        `${counts.moderate} moderate, ${counts.low} low, ${counts.info} info`,
    );
    if (findings.length > 0) {
      console.log("");
      const rows = findings.map((finding) => ({
        severity: finding.severity,
        module: finding.module,
        id: finding.id,
        patched: finding.patched || "-",
        state: finding.exception
          ? finding.exception.expired
            ? `EXCEPTION EXPIRED ${finding.exception.expires}`
            : `excepted to ${finding.exception.expires}`
          : "",
        title:
          finding.title.length > 56
            ? `${finding.title.slice(0, 53)}...`
            : finding.title,
      }));
      const width = (key) =>
        Math.max(key.length, ...rows.map((row) => String(row[key]).length));
      const columns = ["severity", "module", "id", "patched", "state"].filter(
        (key) =>
          key === "severity" ||
          key === "module" ||
          rows.some((row) => row[key] !== ""),
      );
      const header = columns.map((key) => key.padEnd(width(key))).join("  ");
      console.log(header);
      console.log(columns.map((key) => "-".repeat(width(key))).join("  "));
      for (const row of rows) {
        console.log(
          columns.map((key) => String(row[key]).padEnd(width(key))).join("  "),
        );
      }
    }
    for (const entry of staleExceptions) {
      console.log(
        `\nnote: exception for ${entry.module} (${entry.id}) no longer matches an advisory; remove it.`,
      );
    }
  }

  if (expiredExceptions.length > 0) {
    console.error("\nExpired exceptions must be renewed or resolved:");
    for (const finding of expiredExceptions) {
      console.error(
        `  ${finding.module} ${finding.id} expired ${finding.exception.expires}`,
      );
    }
  }
  if (blocking.length > 0) {
    console.error(
      `\nFAIL: ${blocking.length} ${options.failOn}+ finding(s) without a valid exception.`,
    );
    for (const finding of blocking) {
      console.error(
        `  ${finding.severity} ${finding.module} ${finding.id}: ${finding.title}`,
      );
    }
    console.error(
      "\nFix by upgrading the dependency, or record an approved exception with a reason\n" +
        "and expiry in scripts/security/audit-exceptions.json.",
    );
    process.exit(1);
  }
  if (!options.json) {
    console.log("\nPASS: no unapproved critical/high production findings.");
  }
};

try {
  main();
} catch (error) {
  console.error(`audit-gate: ${error.message}`);
  process.exit(2);
}
