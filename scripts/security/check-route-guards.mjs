#!/usr/bin/env node
/**
 * Route-guard coverage (PLAN.md §8.7.4 V4 "admin routes role-checked",
 * §8.7.5 route-authentication sweep, §8.7.3 G, §8.7.2 I2/I12).
 *
 * Medusa does not authenticate a custom route for you: a file under
 * `src/api/admin/**` reaches its handler unless `src/api/middlewares.ts` puts a
 * matcher in front of it. This repo gates them with one family entry
 * (`authenticate("user")` + `adminOriginGuard`) plus one `requireRole(...)`
 * entry per action, so a newly added route file is protected only if someone
 * remembered to add a matcher for it. Nothing about the route file itself makes
 * its absence visible.
 *
 * This gate derives every URL from the route files on disk and holds three
 * families to the rule each one actually has:
 *
 *   admin/custom — an authenticated matcher with `adminOriginGuard` (the CSRF
 *     shape), and a `requireRole(...)` matcher for every write method;
 *   store/custom — every method covered by *some* matcher (an unmatched route
 *     has no rate limit either), and every write method covered by an
 *     authenticating one. Anonymous reads are legal here by design — the
 *     consented gallery, the published review summaries — so the rule is about
 *     writes and coverage, not about authentication on every path;
 *   internal — the route calls its own signed-request verifier and claims a
 *     replay nonce. These are the worker's endpoints: they carry no session, and
 *     a forged result is the highest-consequence request in the app (I8).
 *
 * The matching is done on the matcher RegExp literals themselves (and the named
 * constants they are assigned to), so a family matcher that grows a prefix —
 * `^\/admin\/custom\/quotes(?:\/.*)?$` — is credited for a new nested route,
 * which is the behaviour the middleware really has.
 *
 * Exit codes: 0 every custom route is guarded, 1 an unguarded route, 2 the tree
 * could not be read.
 *
 * Usage:
 *   node scripts/security/check-route-guards.mjs
 *   node scripts/security/check-route-guards.mjs --root <repo-root>
 *   node scripts/security/check-route-guards.mjs --explain all
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = resolve(here, "../..");

const parseArgs = (argv) => {
  let root = DEFAULT_ROOT;
  let explain = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--root") {
      root = resolve(argv[(i += 1)]);
    } else if (arg === "--explain") {
      explain = argv[(i += 1)];
    } else if (arg === "--help" || arg === "-h") {
      console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("*/")[0]);
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { root, explain };
};

/** Remove `//` and block comments, preserving strings (and therefore regex
 *  literals, which live in code, untouched only if they contain no `//`).
 *  Comments matter here: an apostrophe in prose ("the customer's reads") would
 *  otherwise open a string and swallow the rest of the routes array. */
function stripComments(source) {
  let out = "";
  let i = 0;
  let state = "code";
  let quote = "";
  while (i < source.length) {
    const c = source[i];
    const n = source[i + 1];
    if (state === "code") {
      if (c === "/" && n === "/") {
        state = "line";
        i += 2;
        continue;
      }
      if (c === "/" && n === "*") {
        state = "block";
        i += 2;
        continue;
      }
      if (c === '"' || c === "'" || c === "`") {
        state = "string";
        quote = c;
        out += c;
        i += 1;
        continue;
      }
      out += c;
      i += 1;
      continue;
    }
    if (state === "line") {
      if (c === "\n") {
        out += "\n";
        state = "code";
      }
      i += 1;
      continue;
    }
    if (state === "block") {
      if (c === "*" && n === "/") {
        state = "code";
        i += 2;
        continue;
      }
      if (c === "\n") out += "\n";
      i += 1;
      continue;
    }
    if (c === "\\") {
      out += c + (n ?? "");
      i += 2;
      continue;
    }
    if (c === quote) {
      out += c;
      state = "code";
      i += 1;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

const OPENERS = { "(": ")", "[": "]", "{": "}" };
const CLOSERS = new Set([")", "]", "}"]);

function readBalanced(source, start) {
  const open = source[start];
  const close = OPENERS[open];
  if (!close) throw new Error(`readBalanced called on ${JSON.stringify(open)}`);
  let depth = 0;
  let i = start;
  let quote = null;
  while (i < source.length) {
    const c = source[i];
    if (quote) {
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === quote) quote = null;
      i += 1;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      i += 1;
      continue;
    }
    if (c === open) depth += 1;
    else if (c === close) {
      depth -= 1;
      if (depth === 0) return { body: source.slice(start + 1, i), end: i + 1 };
    }
    i += 1;
  }
  throw new Error(`unbalanced ${open} at index ${start}`);
}

/** Split on commas at bracket depth zero, respecting strings and regex
 *  literals. A matcher literal like `/^\/admin\/custom\/(?:x)?$/i` contains
 *  brackets and would otherwise swallow the rest of the table. */
function splitTopLevel(text, separator = ",") {
  const parts = [];
  let depth = 0;
  let quote = null;
  let regex = false;
  let inClass = false;
  let current = "";
  const regexStart = (index) => {
    for (let i = index - 1; i >= 0; i -= 1) {
      const c = text[i];
      if (/\s/.test(c)) continue;
      return "([{,:;=!&|?+-*%<>~^".includes(c);
    }
    return true;
  };
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quote) {
      current += c;
      if (c === "\\") {
        current += text[i + 1] ?? "";
        i += 1;
      } else if (c === quote) {
        quote = null;
      }
      continue;
    }
    if (regex) {
      current += c;
      if (c === "\\") {
        current += text[i + 1] ?? "";
        i += 1;
      } else if (c === "[" && !inClass) {
        inClass = true;
      } else if (c === "]" && inClass) {
        inClass = false;
      } else if (c === "/" && !inClass) {
        regex = false;
      }
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      current += c;
      continue;
    }
    if (c === "/" && regexStart(i)) {
      regex = true;
      current += c;
      continue;
    }
    if (OPENERS[c]) depth += 1;
    else if (CLOSERS.has(c)) depth -= 1;
    if (c === separator && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += c;
  }
  parts.push(current);
  return parts;
}

function walk(dir, predicate, out = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, predicate, out);
    else if (predicate(full)) out.push(full);
  }
  return out;
}

const fromRoot = (root, path) => relative(root, path).split(sep).join("/");

/** Every `const NAME = /re/flags` in the middleware source, so a `matcher: NAME`
 *  reference resolves to the expression the router actually uses. */
function collectMatcherConstants(source) {
  const constants = new Map();
  const pattern = /(?:export\s+)?const\s+([A-Z][A-Z0-9_]*)\s*=\s*(?=\/)/g;
  for (const match of source.matchAll(pattern)) {
    const rest = source.slice(match.index + match[0].length);
    // `rest` is the whole remainder of the file, not the value alone: a constant
    // is followed by its own docstring, the next declaration and the routes
    // array. Read the literal at its start and ignore what follows — passing
    // `rest` to the strict field parser read the flags as `i\n\n/**…` and every
    // constant resolved to null, which made this gate fail on correct code.
    const parsed = readRegexLiteral(rest.trimStart());
    if (parsed) constants.set(match[1], parsed.regex);
  }
  return constants;
}

/** Scan one regex literal starting at `text[0]`. Returns the RegExp and the
 *  index just past its flags; anything after that is the caller's to judge.
 *  The literal is scanned, not regex-matched: `[^/]` inside a character class is
 *  a legal unescaped slash that would end a naive parse. */
function readRegexLiteral(text) {
  if (text[0] !== "/") return null;
  let i = 1;
  let inClass = false;
  for (; i < text.length; i += 1) {
    const c = text[i];
    if (c === "\\") {
      i += 1;
      continue;
    }
    if (c === "[" && !inClass) {
      inClass = true;
      continue;
    }
    if (c === "]" && inClass) {
      inClass = false;
      continue;
    }
    if (c === "/" && !inClass) break;
    if (c === "\n") return null;
  }
  if (i >= text.length) return null;
  const body = text.slice(1, i);
  let end = i + 1;
  while (end < text.length && /[a-z]/.test(text[end])) end += 1;
  const flags = text.slice(i + 1, end);
  try {
    return { regex: new RegExp(body, flags), end };
  } catch {
    return null;
  }
}

/** A matcher value as written: a literal, or a name resolved from the constants.
 *  A field value must be the literal and nothing else, so trailing text is a
 *  refusal here even though `readRegexLiteral` tolerates it. */
function parseRegexLiteral(value) {
  const text = (value ?? "").trim();
  const parsed = readRegexLiteral(text);
  if (!parsed || parsed.end !== text.length) return null;
  return parsed.regex;
}

function resolveMatcher(value, constants) {
  const literal = parseRegexLiteral(value);
  if (literal) return literal;
  const name = /^\s*([A-Z][A-Z0-9_]*)\s*$/.exec(value ?? "");
  if (name) return constants.get(name[1]) ?? null;
  return null;
}

function fieldOf(chunk, field) {
  const pattern = new RegExp(`(?:^|[,{\\s])${field}\\s*:\\s*([\\s\\S]*?)(?=,\\s*[A-Za-z_]+\\s*:|\\}\\s*$)`);
  const match = pattern.exec(chunk);
  return match ? match[1].trim() : null;
}

/** The `methods: [...]` list of an entry, or null when it applies to every
 *  method. Method scoping matters: a `requireRole` entry written for GET does
 *  not authorize a POST on the same matcher. */
function methodsOf(chunk) {
  const value = fieldOf(chunk, "methods");
  if (!value) return null;
  const methods = [...value.matchAll(/"([A-Z]+)"/g)].map((m) => m[1]);
  return methods.length > 0 ? methods : null;
}

const coversMethod = (entry, method) =>
  !entry.methods || entry.methods.includes(method) || entry.methods.includes("ALL");

const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

/** Store routes that are deliberately public *and* deliberately matcher-free.
 *  Exactly one shape qualifies: a bare probe that answers a status code and
 *  reads nothing. Every other anonymous read in this family — the consented
 *  gallery, the published review summaries — still sits behind a rate-limited
 *  matcher, so it is covered by `allMatchers` like any other route.
 *
 *  Empty is the goal; an entry here is a debt someone chose to take, and the
 *  gate refuses any entry that grows a write method. */
const PUBLIC_STORE_ROUTE_PATHS = new Map([
  ["/store/custom", "bare GET 200 probe: no data, no method other than GET"],
]);

function routePath(root, file) {
  const relativePath = fromRoot(root, file);
  const withoutPrefix = relativePath.replace(/^apps\/medusa\/src\/api/, "");
  const path = withoutPrefix.replace(/\/route\.ts$/, "");
  return path
    .split("/")
    .map((segment) => (/^\[.+\]$/.test(segment) ? "probe-id" : segment))
    .join("/");
}

function exportedMethods(source) {
  const methods = new Set();
  for (const method of HTTP_METHODS) {
    const pattern = new RegExp(
      `export\\s+(?:async\\s+)?(?:function|const)\\s+${method}\\b`,
    );
    if (pattern.test(source)) methods.add(method);
  }
  return methods;
}

function main() {
  const { root, explain } = parseArgs(process.argv.slice(2));
  const middlewarePath = join(root, "apps/medusa/src/api/middlewares.ts");
  let source;
  try {
    source = stripComments(readFileSync(middlewarePath, "utf8"));
  } catch (error) {
    console.error(`FAIL cannot read ${fromRoot(root, middlewarePath)}: ${error?.message ?? error}`);
    process.exit(2);
  }

  const constants = collectMatcherConstants(source);

  // Role-gated matchers: the entries of every `*_ROLE_ROUTES` table, plus the
  // inline entries whose middleware list names `requireRole`.
  const roleMatchers = [];
  for (const match of source.matchAll(/([A-Z][A-Z0-9_]*_ROLE_ROUTES)\s*=\s*\[/g)) {
    const open = source.indexOf("[", match.index);
    const { body } = readBalanced(source, open);
    for (const chunk of splitTopLevel(body)) {
      const matcher = fieldOf(chunk, "matcher");
      if (!matcher) continue;
      const regex = resolveMatcher(matcher, constants);
      if (regex) roleMatchers.push({ regex, methods: methodsOf(chunk), source: match[1] });
    }
  }

  const routesStart = source.indexOf("routes: [");
  if (routesStart === -1) {
    console.error("FAIL middlewares.ts has no `routes: [` array to read");
    process.exit(2);
  }
  const { body: routesBody } = readBalanced(source, source.indexOf("[", routesStart));
  const entries = splitTopLevel(routesBody)
    .map((chunk) => chunk.trim())
    .filter(Boolean);

  const authMatchers = [];
  for (const chunk of entries) {
    // A spread of a role table into the array: `...X_ROLE_ROUTES.map(...)`.
    const spread = /\.\.\.([A-Z][A-Z0-9_]*_ROLE_ROUTES)\.map/.exec(chunk);
    if (spread) {
      for (const match of source.matchAll(/([A-Z][A-Z0-9_]*_ROLE_ROUTES)\s*=\s*\[/g)) {
        if (match[1] !== spread[1]) continue;
        const open = source.indexOf("[", match.index);
        const { body } = readBalanced(source, open);
        for (const inner of splitTopLevel(body)) {
          const matcher = fieldOf(inner, "matcher");
          const regex = matcher ? resolveMatcher(matcher, constants) : null;
          if (regex) roleMatchers.push({ regex, methods: methodsOf(inner), source: match[1] });
        }
      }
      continue;
    }
    if (!chunk.includes("authenticate(")) continue;
    const matcher = fieldOf(chunk, "matcher");
    if (!matcher) continue;
    const regex = resolveMatcher(matcher, constants);
    if (!regex) continue;
    authMatchers.push({
      regex,
      hasOriginGuard: /adminOriginGuard/.test(chunk),
      hasRole: /requireRole\(/.test(chunk),
      methods: methodsOf(chunk),
      text: chunk.replace(/\s+/g, " ").slice(0, 80),
    });
    if (/requireRole\(/.test(chunk)) {
      roleMatchers.push({ regex, methods: methodsOf(chunk), source: "inline" });
    }
  }

  // Every entry that carries a resolvable matcher, authenticated or not: the
  // store family needs this to tell "public by design" from "unmatched", and an
  // unmatched route has no rate limit either.
  const allMatchers = [];
  for (const chunk of entries) {
    const matcher = fieldOf(chunk, "matcher");
    const regex = matcher ? resolveMatcher(matcher, constants) : null;
    if (!regex) continue;
    allMatchers.push({
      regex,
      methods: methodsOf(chunk),
      authenticated: chunk.includes("authenticate("),
      text: chunk.replace(/\s+/g, " ").slice(0, 80),
    });
  }

  const isRouteFile = (file) =>
    file.endsWith("/route.ts") || file.endsWith("\\route.ts");

  const routeFiles = walk(
    join(root, "apps/medusa/src/api/admin/custom"),
    isRouteFile,
  );

  if (routeFiles.length === 0) {
    console.error("FAIL no admin/custom route files found — the gate would certify nothing");
    process.exit(2);
  }

  if (explain === "tables") {
    for (const match of source.matchAll(/([A-Z][A-Z0-9_]*_ROLE_ROUTES)\s*=\s*\[/g)) {
      const open = source.indexOf("[", match.index);
      const { body } = readBalanced(source, open);
      const chunks = splitTopLevel(body);
      console.log(`${match[1]}: ${chunks.length} chunks, body ${body.length} chars`);
      for (const chunk of chunks.slice(0, 3)) {
        console.log(`   [${fieldOf(chunk, "matcher")}] ${chunk.trim().slice(0, 90).replace(/\n/g, " ")}`);
      }
    }
    process.exit(0);
  }

  if (explain) {
    const dumpAll = explain === "all";
    console.log(`explain ${explain}`);
    for (const entry of authMatchers) {
      if (!dumpAll && !entry.regex.test(explain)) continue;
      console.log(`  auth: ${entry.regex} origin=${entry.hasOriginGuard} role=${entry.hasRole}`);
    }
    for (const entry of allMatchers) {
      if (!dumpAll && !entry.regex.test(explain)) continue;
      console.log(`  any:  ${entry.regex} auth=${entry.authenticated} methods=${entry.methods}`);
    }
    for (const entry of roleMatchers) {
      if (!dumpAll && !entry.regex.test(explain)) continue;
      console.log(`  role: ${entry.regex} methods=${entry.methods} (${entry.source})`);
    }
    process.exit(0);
  }

  const problems = [];
  const counts = { admin: 0, store: 0, internal: 0 };

  for (const file of routeFiles.sort()) {
    const path = routePath(root, file);
    const methods = exportedMethods(readFileSync(file, "utf8"));
    counts.admin += 1;
    if (methods.size === 0) {
      problems.push(
        `${fromRoot(root, file)}: ${path} exports no HTTP method this gate recognises — the route would be certified unguarded by omission (export function GET / export const GET are the forms it reads)`,
      );
      continue;
    }
    const auth = authMatchers.filter((entry) => entry.regex.test(path));
    if (auth.length === 0) {
      problems.push(
        `${fromRoot(root, file)}: ${path} matches no matcher that authenticates a user — a custom admin route is unauthenticated by default`,
      );
      continue;
    }
    if (!auth.some((entry) => entry.hasOriginGuard)) {
      problems.push(
        `${fromRoot(root, file)}: ${path} is authenticated but no covering entry carries adminOriginGuard (CSRF shape)`,
      );
    }
    const writes = [...methods].filter((method) => method !== "GET");
    for (const method of writes) {
      const covered = roleMatchers.some(
        (entry) => entry.regex.test(path) && coversMethod(entry, method),
      );
      if (!covered) {
        problems.push(
          `${fromRoot(root, file)}: ${path} exports ${method} but no requireRole entry for ${method} covers it`,
        );
      }
    }
  }

  // Store family: public reads are legal here (the consented gallery, the
  // published review summaries), so the rule is coverage for every method and
  // authentication for every write. A route nobody matched has no rate limit
  // either, which is why coverage is checked even where auth is not required.
  const storeFiles = walk(
    join(root, "apps/medusa/src/api/store/custom"),
    isRouteFile,
  );
  if (storeFiles.length === 0) {
    problems.push(
      "no store/custom route files found — the gate would certify nothing",
    );
  }
  for (const file of storeFiles.sort()) {
    const path = routePath(root, file);
    const methods = exportedMethods(readFileSync(file, "utf8"));
    counts.store += 1;
    if (methods.size === 0) {
      problems.push(
        `${fromRoot(root, file)}: ${path} exports no HTTP method this gate recognises — the route would be certified unguarded by omission (export function GET / export const GET are the forms it reads)`,
      );
      continue;
    }
    if (PUBLIC_STORE_ROUTE_PATHS.has(path)) {
      const extra = [...methods].filter((method) => method !== "GET");
      if (extra.length > 0) {
        problems.push(
          `${fromRoot(root, file)}: ${path} is declared public but exports ${extra.join(", ")}`,
        );
      }
      continue;
    }
    for (const method of methods) {
      const covering = allMatchers.filter(
        (entry) => entry.regex.test(path) && coversMethod(entry, method),
      );
      if (covering.length === 0) {
        problems.push(
          `${fromRoot(root, file)}: ${method} ${path} matches no middleware entry — an unmatched custom store route has no guard and no rate limit`,
        );
      } else if (method !== "GET" && !covering.some((entry) => entry.authenticated)) {
        problems.push(
          `${fromRoot(root, file)}: ${method} ${path} is covered only by unauthenticated middleware — a custom store write must require a customer`,
        );
      }
    }
  }

  // Internal family: no session, so the signed request *is* the authentication
  // (§8.7.4 I8 — a forged worker result is the highest-consequence request here).
  const internalFiles = walk(
    join(root, "apps/medusa/src/api/internal"),
    isRouteFile,
  );
  for (const file of internalFiles.sort()) {
    const internalSource = readFileSync(file, "utf8");
    const path = routePath(root, file);
    counts.internal += 1;
    if (!/verify[A-Za-z]*Signature\s*\(/.test(internalSource)) {
      problems.push(
        `${fromRoot(root, file)}: ${path} never calls a signed-request verifier — an internal route carries no session, so the signature is its only authentication`,
      );
    }
    if (!/claimReplayNonce\s*\(/.test(internalSource)) {
      problems.push(
        `${fromRoot(root, file)}: ${path} never claims a replay nonce — a captured signed body would replay`,
      );
    }
  }

  if (problems.length > 0) {
    for (const problem of problems) console.error(`FAIL ${problem}`);
    console.error(`\n${problems.length} unguarded route problem(s).`);
    console.error(
      "Admin: one family matcher (authenticate + adminOriginGuard) and one requireRole entry per action in apps/medusa/src/api/middlewares.ts. Store writes: authenticate(\"customer\"). Internal: the shared signed verifier plus claimReplayNonce.",
    );
    process.exit(1);
  }

  console.log(
    `ok   admin/custom: authenticated, origin-guarded and role-gated for writes (${counts.admin} routes)`,
  );
  console.log(
    `ok   store/custom: every method matched, every write authenticated (${counts.store} routes)`,
  );
  console.log(
    `ok   internal: signature verified and replay nonce claimed (${counts.internal} routes)`,
  );
}

try {
  main();
} catch (error) {
  console.error(`FAIL admin route-guard check could not run: ${error?.message ?? error}`);
  process.exit(2);
}
