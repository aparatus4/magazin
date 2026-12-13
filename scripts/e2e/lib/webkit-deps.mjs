/**
 * WebKit on this workstation: a user-space library shim.
 *
 * Playwright ships WebKit as an Ubuntu build. On this Arch box the binary
 * cannot resolve four families of sonames that Arch does not package at those
 * versions — ICU 74 (Arch is on 78), `libxml2.so.2` (Arch moved to `.so.16`),
 * and flite's `libflite*.so.1`, which Arch does not ship at all. `npx playwright
 * install-deps` and its `sudo apt-get` advice are not options here: this
 * workstation takes no privileged package step.
 *
 * The fix is a no-root one: the three Ubuntu `.deb`s are extracted into
 * `~/.local/share/playwright-webkit-deps`, and the sonames WebKit cannot find
 * are handed to the browser process through `LD_PRELOAD`. `LD_LIBRARY_PATH`
 * cannot do it — `minibrowser-wpe/MiniBrowser` overwrites that variable for
 * its own bundled directories before exec'ing WebKit, which is exactly why the
 * first attempt at this failed.
 *
 * Nothing here is guessed: the missing sonames are read from `ldd` on the real
 * binary, so a Playwright upgrade that wants a different ICU majors this list
 * instead of launching a process that dies with a bare loader error.
 *
 * `scripts/e2e/install-webkit-deps.sh` populates the directory and prints the
 * sonames it provided.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PLAYWRIGHT_WEBKIT = path.join(
  process.env.PLAYWRIGHT_BROWSERS_PATH ??
    path.join(os.homedir(), ".cache", "ms-playwright"),
);

export const DEPS_ROOT =
  process.env.FORMA_WEBKIT_LIBS ??
  path.join(
    os.homedir(),
    ".local",
    "share",
    "playwright-webkit-deps",
    "root",
    "usr",
    "lib",
    "x86_64-linux-gnu",
  );

export const INSTALL_HINT =
  "bash scripts/e2e/install-webkit-deps.sh  (no root needed; it extracts the three Ubuntu .deb packages into ~/.local/share/playwright-webkit-deps)";

/** The newest `webkit-<rev>` a Playwright install left behind. */
export function webkitBundle() {
  const entries = fs
    .readdirSync(PLAYWRIGHT_WEBKIT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith("webkit-"))
    .map((entry) => entry.name)
    .sort((a, b) => Number(a.split("-")[1]) - Number(b.split("-")[1]));

  if (!entries.length) {
    throw new Error(
      `no Playwright WebKit build under ${PLAYWRIGHT_WEBKIT} — run \`npx playwright install webkit\``,
    );
  }

  return path.join(PLAYWRIGHT_WEBKIT, entries.at(-1));
}

/**
 * The sonames the WebKit binary (and its WPE library) cannot resolve, in
 * dependency-first order. `ldd` is asked with the bundle's own library path,
 * which is what the launcher's wrapper script sets — omitting it reports the
 * bundle's own libs as missing.
 */
function missingSonames(bundle) {
  const browser = path.join(bundle, "minibrowser-wpe", "bin", "MiniBrowser");
  const webkitLib = path.join(
    bundle,
    "minibrowser-wpe",
    "lib",
    "libWPEWebKit-2.0.so.1",
  );
  const libPath = [
    path.join(bundle, "minibrowser-wpe", "lib"),
    path.join(bundle, "minibrowser-wpe", "sys", "lib"),
  ].join(":");

  const found = new Set();
  for (const target of [browser, webkitLib]) {
    if (!fs.existsSync(target)) continue;
    const output = execFileSync("ldd", [target], {
      encoding: "utf8",
      env: { ...process.env, LD_LIBRARY_PATH: libPath },
    });
    for (const line of output.split("\n")) {
      const match = line.match(/^\s*(\S+)\s+=>\s+not found\s*$/);
      if (match) found.add(match[1]);
    }
  }

  return found;
}

/** NEEDED sonames of one extracted library, used only for ordering. */
function needed(soname) {
  const file = path.join(DEPS_ROOT, soname);
  if (!fs.existsSync(file)) return [];
  try {
    const dynamic = execFileSync("readelf", ["-d", file], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return Array.from(dynamic.matchAll(/\(NEEDED\)\s+Shared library: \[([^\]]+)\]/g))
      .map((match) => match[1])
      .filter((name) => name !== soname);
  } catch {
    return [];
  }
}

/**
 * Orders the missing sonames so a library is preloaded after everything it
 * needs: the loader resolves `LD_PRELOAD` entries left to right, so preloading
 * `libicuuc` before `libicudata` fails with the same "cannot open shared
 * object" error this whole shim exists to fix.
 */
function dependencyOrder(sonames) {
  const pending = new Set(sonames);
  const ordered = [];
  const seen = new Set();

  const visit = (soname) => {
    if (seen.has(soname)) return;
    seen.add(soname);
    for (const dep of needed(soname)) {
      if (pending.has(dep)) visit(dep);
    }
    ordered.push(soname);
  };

  for (const soname of sonames) visit(soname);
  return ordered;
}

/**
 * The environment WebKit's browser process needs on this host. Throws with the
 * installer's name when the shim is absent, rather than launching a browser
 * that dies with a loader error the caller cannot act on.
 */
export function webkitLaunchEnv() {
  const bundle = webkitBundle();
  const missing = missingSonames(bundle);

  // Nothing missing (a future bundle that targets Arch, or a Mac): run plainly.
  if (!missing.size) return { ...process.env };

  const unresolved = [...missing].filter(
    (soname) => !fs.existsSync(path.join(DEPS_ROOT, soname)),
  );
  if (unresolved.length) {
    throw new Error(
      `WebKit needs ${unresolved.join(", ")}, which ${DEPS_ROOT} does not hold.\n` +
        `Install the shim with: ${INSTALL_HINT}`,
    );
  }

  const preload = dependencyOrder(missing)
    .map((soname) => path.join(DEPS_ROOT, soname))
    .join(":");

  return {
    ...process.env,
    LD_PRELOAD: [preload, process.env.LD_PRELOAD].filter(Boolean).join(":"),
  };
}
