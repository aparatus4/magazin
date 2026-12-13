#!/usr/bin/env node
/**
 * Admin route-guard coverage (PLAN.md §8.7.4 V4 "admin routes role-checked",
 * §8.7.5 route-authentication sweep, §8.7.3 G).
 *
 * Medusa does not authenticate a custom route for you: a file under
 * `src/api/admin/**` reaches its handler unless `src/api/middlewares.ts` puts a
 * matcher in front of it. This repo gates them with one family entry
 * (`authenticate("user")` + `adminOriginGuard`) plus one `requireRole(...)`
 * entry per action, so a newly added route file is protected only if someone
 * remembered to add a matcher for it. Nothing about the route file itself makes
 * its absence visible.
 *
 * This gate derives every URL from the route files on disk and requires, for
 * each one:
 *   1. a matcher from an entry that carries `authenticate("user")`;
 *   2. the same entry carries `adminOriginGuard` (the CSRF shape);
 *   3. for a route that exports a write method (POST/PUT/PATCH/DELETE), a
 *      matcher from a `requireRole(...)` entry covering it.
 *
 * The matching is done on the matcher RegExp literals themselves (and the named
 * constants they are assigned to), so a family matcher that grows a prefix —
 * `^\/admin\/custom\/quotes(?:\/.*)?$` — is credited for a new nested route,
 * which is the behaviour the middleware really has.
 *
 * Exit codes: 0 every admin/custom route is guarded, 1 an unguarded route, 2 the
 * tree could not be read.
 *
 * Usage:
 *   node scripts/security/check-admin-route-guards.mjs
 *   node scripts/security/check-admin-route-guards.mjs --root <repo-root>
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
    const regex = parseRegexLiteral(rest);
    if (regex) constants.set(match[1], regex);
  }
  return constants;
}

/** A matcher value as written: a literal, or a name resolved from the constants.
 *  The literal is scanned, not regex-matched: `[^/]` inside a character class is
 *  a legal unescaped slash that would end a naive parse. */
function parseRegexLiteral(value) {
  const text = value.trim();
  if (!text.startsWith("/")) return null;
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
  const flags = text.slice(i + 1).trim();
  if (!/^[a-z]*$/.test(flags)) return null;
  try {
    return new RegExp(body, flags);
  } catch {
    return null;
  }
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

  const routeFiles = walk(
    join(root, "apps/medusa/src/api/admin/custom"),
    (file) => file.endsWith("/route.ts") || file.endsWith("\\route.ts"),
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
    for (const entry of roleMatchers) {
      if (!dumpAll && !entry.regex.test(explain)) continue;
      console.log(`  role: ${entry.regex} methods=${entry.methods} (${entry.source})`);
    }
    process.exit(0);
  }

  const problems = [];
  let checked = 0;
  for (const file of routeFiles.sort()) {
    const path = routePath(root, file);
    const methods = exportedMethods(readFileSync(file, "utf8"));
    const auth = authMatchers.filter((entry) => entry.regex.test(path));
    checked += 1;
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

  if (problems.length > 0) {
    for (const problem of problems) console.error(`FAIL ${problem}`);
    console.error(`\n${problems.length} unguarded admin route(s).`);
    console.error(
      "Add a family matcher (authenticate + adminOriginGuard) and one requireRole entry per action in apps/medusa/src/api/middlewares.ts.",
    );
    process.exit(1);
  }

  console.log(
    `ok   every admin/custom route is authenticated, origin-guarded and role-gated for writes (${checked} routes)`,
  );
}

try {
  main();
} catch (error) {
  console.error(`FAIL admin route-guard check could not run: ${error?.message ?? error}`);
  process.exit(2);
}
