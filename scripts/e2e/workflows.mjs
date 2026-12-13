/**
 * Workflow integration gate for PLAN.md §8.5's "integration tests for Medusa
 * workflows: quote → order, commission stages, deposit/balance".
 *
 * These are the existing `medusa exec` verifiers, which drive the real
 * workflows against the real database — compose them into one command instead
 * of leaving the operator to remember the set and its order.
 *
 * They refuse to run while a `medusa develop` server is up (the workflows and
 * the scheduler share the process/ports), so this gate checks that first and
 * says what to stop rather than failing obscurely mid-run.
 *
 * Run: `node scripts/e2e/workflows.mjs`.
 */
import { spawn } from "node:child_process";
import path from "node:path";

const MEDUSA_DIR = path.resolve("apps/medusa");

const SUITES = [
  {
    name: "quote → order",
    script: "verify:quote-checkout",
    covers: "capabilities → quote → accept → payment intent → order link",
  },
  {
    name: "commission stages and deposit/balance",
    script: "verify:commissions",
    covers: "transitions, guards, charges, deposit/balance arithmetic",
  },
  {
    name: "review request workflow",
    script: "verify:reviews",
    covers: "eligibility from a shipped fulfilment, one request per order",
  },
];

const serverUp = await medusaReachable();
if (serverUp) {
  console.log(
    "SKIP: a Medusa server is answering on :9000. Stop it (`Ctrl-C` in the dev\n" +
      "      terminal) and re-run: these verifiers run the workflows in-process.",
  );
  process.exit(0);
}

const results = [];

for (const suite of SUITES) {
  const started = Date.now();
  const output = await run("pnpm", ["--dir", MEDUSA_DIR, suite.script]);
  const tally = /(\d+) passed, (\d+) failed/.exec(output.text);
  const seconds = ((Date.now() - started) / 1000).toFixed(0);

  if (output.code === 0 && tally && tally[2] === "0") {
    results.push(["PASS", suite.name, `${tally[1]} passed, ${seconds}s`]);
    console.log(`PASS  ${suite.name}  ${tally[1]} passed, ${seconds}s`);
    continue;
  }

  results.push([
    "FAIL",
    suite.name,
    tally ? `${tally[1]} passed, ${tally[2]} failed` : `exit ${output.code}`,
  ]);
  console.log(
    `FAIL  ${suite.name}  ${tally ? `${tally[2]} failed` : `exit ${output.code}`}`,
  );
  // The verifier's own output names the failing assertion; print the tail.
  console.log(indent(tail(output.text, 40)));
}

const failed = results.filter(([status]) => status === "FAIL");
console.log(
  `\nworkflows: ${results.length - failed.length}/${results.length} suites passed`,
);
if (failed.length) process.exitCode = 1;

/** True when something answers Medusa's health route on the loopback. */
async function medusaReachable() {
  try {
    const response = await fetch("http://127.0.0.1:9000/health", {
      signal: AbortSignal.timeout(1_500),
    });
    return response.ok;
  } catch {
    return false;
  }
}

function run(command, args) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: path.resolve("."),
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let text = "";
    child.stdout.on("data", (chunk) => {
      text += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      text += chunk.toString();
    });
    child.on("close", (code) => resolve({ code, text }));
  });
}

const tail = (text, lines) =>
  text.trimEnd().split("\n").slice(-lines).join("\n");
const indent = (text) =>
  text
    .split("\n")
    .map((line) => `      ${line}`)
    .join("\n");
