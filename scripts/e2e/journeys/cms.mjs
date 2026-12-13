/**
 * Journey 5 (PLAN.md §8.5) — the CMS content that actually renders.
 *
 * The negative half lives in `discovery.mjs`: a storefront with no CMS keeps the
 * honest empty band. This journey proves the positive half against a
 * CMS-backed origin, and the three things that make it trustworthy to an
 * editor:
 *
 *   1. the index and the home band read the same published documents from
 *      Payload, server-rendered (the raw HTML carries the titles, not just the
 *      RSC flight text);
 *   2. a real save in the CMS reaches the storefront without a redeploy. The
 *      read is `use cache` + tag and the webhook calls `revalidateTag(tag,
 *      "max")`, which serves one stale pass and then the new document — so the
 *      journey polls and reports how many passes it took instead of assuming
 *      the first request is fresh;
 *   3. a locale with no translation serves the content locale and says so
 *      (D-61), and when nothing is published the empty band returns rather than
 *      a broken grid.
 *
 * Against the live staging origin:
 *
 *   E2E_BASE_URL=https://www.3dprintstudio.ro \
 *   E2E_CMS_CREDENTIAL_FILE=~/.config/forma/cms-admin.txt \
 *   E2E_REQUIRE_CMS_LOOP=1 node scripts/e2e/journeys/cms.mjs
 *
 * `E2E_CMS_UNPUBLISH_ALL=1` adds the empty-band proof. It restores every
 * document in a `finally` block and verifies the six are published again; it is
 * opt-in because unpublishing live case studies is a content mutation, and a
 * read-only run may not do that by default. Without it the empty band is
 * asserted on any origin whose CMS publishes nothing (the organic negative
 * mode), and printed as SKIP on a populated one.
 *
 * Credentials never appear in this file or in its output: `E2E_CMS_EMAIL` +
 * `E2E_CMS_PASSWORD`, or a mode-600 file named by `E2E_CMS_CREDENTIAL_FILE`
 * carrying `email: …` / `password: …` lines.
 */
import { readFileSync } from "node:fs";

import { BASE, createSuite, settle } from "../lib/harness.mjs";

const suite = await createSuite("cms");
const { page, check } = suite;

const isLocal = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE);
const CMS = (
  process.env.E2E_CMS_URL ?? (isLocal ? "" : "https://cms.3dprintstudio.ro")
).replace(/\/$/, "");

const REQUIRE_LOOP = process.env.E2E_REQUIRE_CMS_LOOP === "1";
const UNPUBLISH_ALL = process.env.E2E_CMS_UNPUBLISH_ALL === "1";

const STAMP = `e2e ${Date.now().toString(36)}`;

const firstLine = (error) =>
  String(error?.message ?? error)
    .split("\n")[0]
    .trim();

// --- HTTP ------------------------------------------------------------------

/** A page's server-rendered HTML, never a cached copy from an earlier pass. */
const fetchPage = async (path) => {
  const response = await fetch(`${BASE}${path}`, {
    headers: { accept: "text/html" },
    cache: "no-store",
  });
  const body = await response.text();
  if (response.status !== 200) {
    throw new Error(`${path} answered ${response.status}`);
  }
  return body;
};

/** The escaping React applies to text, so a title with `&` still matches. */
const escapeHtml = (value) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#x27;");

/** How many cards the server-rendered markup carries (RSC text excluded). */
const renderedCards = (html) => (html.match(/class="product-card__title"/g) ?? []).length;

/**
 * Polls a probe until it answers what the check expects, and reports how many
 * passes it needed. `revalidateTag(tag, "max")` is stale-while-revalidate: the
 * first request after a save is served the old entry and refreshes in the
 * background, so a one-shot read is the wrong shape for this page family.
 */
const poll = async (label, probe, accept, { attempts = 12, gap = 1_500 } = {}) => {
  const started = Date.now();
  let last;
  for (let pass = 1; pass <= attempts; pass += 1) {
    last = await probe();
    if (accept(last)) return { ...last, passes: pass, ms: Date.now() - started };
    if (pass < attempts) await new Promise((resolve) => setTimeout(resolve, gap));
  }
  throw new Error(
    `${label}: still stale after ${attempts} passes (${Date.now() - started} ms); last read ${JSON.stringify(last).slice(0, 200)}`,
  );
};

// --- CMS client ------------------------------------------------------------

const credentials = () => {
  const email = process.env.E2E_CMS_EMAIL;
  const password = process.env.E2E_CMS_PASSWORD;
  if (email && password) return { email, password };

  const file = process.env.E2E_CMS_CREDENTIAL_FILE;
  if (!file) return null;

  try {
    const text = readFileSync(file, "utf8");
    const parsedEmail = /email:\s*(\S+)/.exec(text)?.[1];
    const parsedPassword = /password:\s*(\S+)/.exec(text)?.[1];
    return parsedEmail && parsedPassword
      ? { email: parsedEmail, password: parsedPassword }
      : null;
  } catch {
    return null;
  }
};

const signIn = async () => {
  const creds = credentials();
  if (!creds) return null;

  const response = await fetch(`${CMS}/api/users/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(creds),
  });
  const session = await response.json().catch(() => ({}));
  if (response.status !== 200 || typeof session.token !== "string") {
    throw new Error(`CMS sign-in answered ${response.status}`);
  }
  return { ...creds, token: session.token };
};

const cmsJson = async (path, init = {}) => {
  const response = await fetch(`${CMS}/api${path}`, {
    ...init,
    headers: { accept: "application/json", "content-type": "application/json", ...init.headers },
    cache: "no-store",
  });
  const body = await response.json().catch(() => ({}));
  if (response.status !== 200) {
    throw new Error(`CMS ${path} answered ${response.status}: ${JSON.stringify(body.errors ?? body).slice(0, 240)}`);
  }
  return body;
};

/** Published projects in the content locale, newest year first (the page's order). */
const publishedProjects = async () => {
  if (!CMS) return null;

  const body = await cmsJson(
    "/projects?where[_status][equals]=published&locale=en&fallbackLocale=none&depth=0&limit=100",
  );
  const docs = (body.docs ?? []).filter(
    (doc) =>
      (typeof doc.id === "string" || typeof doc.id === "number") &&
      typeof doc.slug === "string" &&
      typeof doc.title === "string" &&
      doc.title.trim().length > 0,
  );

  // Stable, like the storefront's `sort=-year`: ties keep CMS order.
  return docs.sort((a, b) => (Number(b.year) || 0) - (Number(a.year) || 0));
};

const projectInLocale = async (slug, locale) => {
  const body = await cmsJson(
    `/projects?where[slug][equals]=${encodeURIComponent(slug)}&where[_status][equals]=published&locale=${locale}&fallbackLocale=none&depth=0&limit=1`,
  );
  return body.docs?.[0] ?? null;
};

/** The paragraph strings of a Payload Lexical document, for a copy comparison. */
const richTextParagraphs = (input) => {
  const out = [];
  const nodes = Array.isArray(input) ? input : Array.isArray(input?.children) ? input.children : [];

  const walk = (children) => {
    for (const child of Array.isArray(children) ? children : []) {
      if (!child || typeof child !== "object") continue;
      if (
        typeof child.type === "string" &&
        ["paragraph", "quote", "heading", "listitem"].includes(child.type)
      ) {
        const text = (Array.isArray(child.children) ? child.children : [])
          .map((node) => (typeof node?.text === "string" ? node.text : ""))
          .join("")
          .trim();
        if (text) out.push(text);
        continue;
      }
      walk(child.children);
    }
  };

  walk(nodes);
  return out;
};

const patchProject = async (token, id, body) => {
  const response = await fetch(`${CMS}/api/projects/${id}?locale=en`, {
    method: "PATCH",
    headers: {
      authorization: `JWT ${token}`,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (response.status !== 200) {
    throw new Error(
      `CMS PATCH ${id} answered ${response.status}: ${JSON.stringify(payload.errors ?? payload).slice(0, 240)}`,
    );
  }
  return payload.doc;
};

/** A restore must not be lost to one dropped request; three tries, then loud. */
const patchWithRetry = async (token, id, body, attempts = 3) => {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await patchProject(token, id, body);
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
    }
  }
  throw new Error(`could not restore ${id}: ${firstLine(lastError)}`);
};

// --- expected data ---------------------------------------------------------

let expected = [];
let cmsError = null;
try {
  expected = (await publishedProjects()) ?? [];
} catch (error) {
  cmsError = firstLine(error);
  expected = [];
}

const negative = expected.length === 0;

if (negative) {
  console.log(
    cmsError
      ? `NOTE  the CMS API at ${CMS || "(none)"} could not be read (${cmsError}); running the empty-state half only`
      : "NOTE  this origin has no published projects; running the empty-state half only",
  );
}

const skip = async (title, reason, required = false) => {
  if (required) {
    // The acceptance run may not skip what it asked for: turn a missing
    // precondition into a failure so it is visible instead of green.
    await check(title, async () => {
      throw new Error(reason);
    });
    return;
  }
  console.log(`SKIP  ${title}\n      ${reason}`);
};

// --- 1/2. the index, server-rendered, in both locales ----------------------

for (const locale of ["ro", "en"]) {
  await check(
    `the ${locale} project index renders the published case studies server-side`,
    async () => {
      if (negative) {
        const html = await fetchPage(`/${locale}/projects`);
        if (!html.includes('class="empty-band"') || renderedCards(html) !== 0) {
          throw new Error(
            `expected the honest empty band, found ${renderedCards(html)} cards`,
          );
        }
        return;
      }

      // `revalidateTag(tag, "max")` serves one stale entry after any content
      // change, so a single read can report the previous state as fact. Poll
      // until the index converges on the CMS's list; a genuinely empty page
      // never converges and still fails.
      const readAt = () => fetchPage(`/${locale}/projects`);
      await poll(
        `${locale} index HTML`,
        async () => {
          const html = await readAt();
          return { html, cards: renderedCards(html) };
        },
        ({ cards }) => cards === expected.length,
        { attempts: 4 },
      );

      const rendered = await poll(
        `${locale} index DOM`,
        async () => {
          await settle(page, `/${locale}/projects`);
          const titles = await page.locator(".product-card__title").allInnerTexts();
          const covers = await page
            .locator(".product-card__media img")
            .evaluateAll((images) =>
              images.map((image) => ({
                src: image.currentSrc || image.src,
                width: image.naturalWidth,
              })),
            );
          return { html: await readAt(), titles, covers };
        },
        ({ titles }) => titles.length === expected.length,
        { attempts: 4 },
      );

      const missing = expected
        .filter((project) => !rendered.html.includes(escapeHtml(project.title)))
        .map((project) => project.title);
      if (missing.length) {
        throw new Error(`titles absent from the server-rendered HTML: ${missing.join(", ")}`);
      }

      const want = expected.map((project) => project.title.trim()).sort();
      const got = rendered.titles.map((title) => title.trim()).sort();
      if (JSON.stringify(want) !== JSON.stringify(got)) {
        throw new Error(`the browser rendered ${JSON.stringify(got).slice(0, 240)}`);
      }

      const covers = rendered.covers;
      if (covers.length !== expected.length) {
        throw new Error(`${covers.length} covers for ${expected.length} cards`);
      }
      const broken = covers.filter(
        (cover) => !/\/api\/media\/file\/|%2Fapi%2Fmedia%2Ffile%2F/i.test(cover.src) || cover.width === 0,
      );
      if (broken.length) {
        throw new Error(`${broken.length} covers did not load from the CMS: ${JSON.stringify(broken.slice(0, 2))}`);
      }
    },
  );
}

// --- 3/4. the detail page, and D-61's fallback note ------------------------

const target = expected[0] ?? null;

const readDetail = (locale, expectedHeading) =>
  poll(
    `${locale} detail page`,
    async () => {
      await settle(page, `/${locale}/projects/${target.slug}`);
      const heading = (await page.locator("h1").first().innerText()).trim();
      const body = await page
        .locator(".split__block .section-copy")
        .allInnerTexts()
        .then((paragraphs) => paragraphs.map((paragraph) => paragraph.trim()).filter(Boolean));
      const note = page.locator("[data-content-locale]");
      const noteCount = await note.count();
      return {
        heading,
        body,
        noteCount,
        noteText: noteCount ? (await note.first().innerText()).trim() : "",
      };
    },
    (detail) => !expectedHeading || detail.heading === expectedHeading.trim(),
    { attempts: 3 },
  );

if (target) {
  const [enDoc, roDoc] = await Promise.all([
    projectInLocale(target.slug, "en").catch(() => null),
    projectInLocale(target.slug, "ro").catch(() => null),
  ]);
  const untranslated = !roDoc?.title;
  const brief = richTextParagraphs(enDoc?.brief?.root?.children ?? enDoc?.brief);

  await check(
    "a case study renders its CMS copy and the honest note when it is not translated",
    async () => {
      const detail = await readDetail(
        "ro",
        untranslated ? target.title : (roDoc?.title ?? target.title),
      );

      if (!detail.body.length) {
        throw new Error("the detail page rendered no body paragraphs");
      }
      if (brief.length && !detail.body.some((paragraph) => paragraph.includes(brief[0].slice(0, 60)))) {
        throw new Error("the rendered body is not the CMS document's brief");
      }

      if (untranslated) {
        if (detail.heading !== target.title.trim()) {
          throw new Error(`the Romanian URL served "${detail.heading}", not the content-locale title`);
        }
        if (!detail.noteCount) {
          throw new Error("the untranslated case study is presented as Romanian: no content-locale note");
        }
        if (!detail.noteText || !/englez/i.test(detail.noteText)) {
          throw new Error(`the note does not name the English original: "${detail.noteText}"`);
        }
        console.log(
          `\n      ro detail: English copy served with the D-61 note ("${detail.noteText.slice(0, 60)}…")`,
        );
      } else if (detail.heading !== roDoc.title.trim()) {
        throw new Error(`the Romanian URL served "${detail.heading}", not "${roDoc.title}"`);
      } else if (detail.noteCount) {
        throw new Error("a translated case study still carries the not-translated note");
      }
    },
    120_000,
  );

  await check("the English case study renders the content locale without a note", async () => {
    const detail = await readDetail("en", target.title);
    if (detail.heading !== target.title.trim()) {
      throw new Error(`the English URL served "${detail.heading}"`);
    }
    if (!detail.body.length) throw new Error("the English detail page rendered no body paragraphs");
    if (detail.noteCount) throw new Error("the English page carries a not-translated note");
  });
}

// --- 5. the home band reads the same source --------------------------------

await check("the home band renders the same published projects, not its empty state", async () => {
  if (negative) {
    await settle(page, "/ro");
    const band = page.locator('section[aria-labelledby="projects-title"]');
    if (await band.locator(".product-card").count()) {
      throw new Error("the empty CMS still produced project cards");
    }
    if (!(await band.locator(".empty-band").count())) {
      throw new Error("the band rendered neither cards nor the honest empty state");
    }
    return;
  }

  const want = expected.slice(0, 3);
  const seen = await poll(
    "home band",
    async () => {
      await settle(page, "/ro");
      const band = page.locator('section[aria-labelledby="projects-title"]');
      return {
        cards: await band.locator(".product-card").count(),
        empty: await band.locator(".empty-band").count(),
        hrefs: await band.locator("a[href*='/projects/']").evaluateAll((links) =>
          links.map((link) => new URL(link.href).pathname),
        ),
      };
    },
    (value) =>
      value.cards === want.length &&
      value.empty === 0 &&
      want.every((project) => value.hrefs.some((href) => href.endsWith(`/projects/${project.slug}`))),
    { attempts: 4, gap: 1_500 },
  );

  console.log(
    `\n      home band: ${seen.cards} projects after ${seen.passes} pass(es) — ${want.map((p) => p.slug).join(", ")}`,
  );
});

// --- 6. a real save reaches the storefront without a deploy ----------------

const loopTitle = "a real CMS save reaches the storefront without a redeploy";

if (!target) {
  await skip(loopTitle, "no published project to edit on this origin", REQUIRE_LOOP);
} else if (!credentials()) {
  await skip(
    loopTitle,
    "set E2E_CMS_EMAIL + E2E_CMS_PASSWORD, or E2E_CMS_CREDENTIAL_FILE, to prove the editor loop",
    REQUIRE_LOOP,
  );
} else {
  await check(
    loopTitle,
    async () => {
      const session = await signIn();
      if (!session) throw new Error("the CMS credential could not be read");

      const original = target.title.trim();
      const edited = `${original} · ${STAMP}`;

      try {
        await patchProject(session.token, target.id, { title: edited });
        const detail = await poll(
          "detail page",
          async () => ({ html: await fetchPage(`/ro/projects/${target.slug}`) }),
          ({ html }) => html.includes(escapeHtml(edited)),
        );
        const index = await poll(
          "project index",
          async () => ({ html: await fetchPage("/ro/projects") }),
          ({ html }) => html.includes(escapeHtml(edited)),
        );
        const home = await poll(
          "home band",
          async () => ({ html: await fetchPage("/ro") }),
          ({ html }) => html.includes(escapeHtml(edited)),
        );

        console.log(
          `\n      "${original}" → "${edited}"\n` +
            `      detail ${detail.passes} pass(es)/${detail.ms} ms, index ${index.passes}/${index.ms} ms, home ${home.passes}/${home.ms} ms`,
        );
      } finally {
        await patchWithRetry(session.token, target.id, { title: original });

        // The original title is a prefix of the edited one, so the restore is
        // proven by the marker's *absence*, never by the old string's presence.
        const back = await poll(
          "restore",
          async () => ({ html: await fetchPage(`/ro/projects/${target.slug}`) }),
          ({ html }) => !html.includes(escapeHtml(STAMP)),
        );
        const reread = await projectInLocale(target.slug, "en");
        if (reread?.title !== original) {
          throw new Error(`the CMS still holds "${reread?.title}" after the restore`);
        }
        console.log(`      restored after ${back.passes} pass(es)/${back.ms} ms`);
      }
    },
    240_000,
  );
}

// --- 7. nothing published → the honest empty band --------------------------

const emptyTitle = "with nothing published the honest empty band returns";

if (negative) {
  // Already asserted by the index and home-band checks above; print the verdict
  // as its own line so a run against a CMS-less origin reads complete.
  await check(emptyTitle, async () => {
    const html = await fetchPage("/ro/projects");
    if (renderedCards(html) !== 0 || !html.includes('class="empty-band"')) {
      throw new Error("the empty index rendered cards or no empty state");
    }
  });
} else if (!UNPUBLISH_ALL) {
  await skip(
    emptyTitle,
    "the origin publishes live case studies; set E2E_CMS_UNPUBLISH_ALL=1 to unpublish, assert and restore them",
  );
} else if (!credentials()) {
  await skip(
    emptyTitle,
    "E2E_CMS_UNPUBLISH_ALL needs CMS credentials to publish the documents back",
    true,
  );
} else {
  await check(
    emptyTitle,
    async () => {
      const session = await signIn();
      if (!session) throw new Error("the CMS credential could not be read");

      const all = (await cmsJson("/projects?limit=100&depth=0&draft=true&locale=en")).docs ?? [];
      const ids = all.map((doc) => doc.id);
      if (!ids.length) throw new Error("the CMS returned no documents to unpublish");

      const setStatus = async (status) => {
        for (const id of ids) await patchWithRetry(session.token, id, { _status: status });
      };

      try {
        await setStatus("draft");

        const emptyIndex = async (locale) =>
          poll(
            `${locale} index`,
            async () => ({ html: await fetchPage(`/${locale}/projects`) }),
            ({ html }) => renderedCards(html) === 0 && html.includes('class="empty-band"'),
          );

        const ro = await emptyIndex("ro");
        const en = await emptyIndex("en");

        const homeBand = await poll(
          "home band",
          async () => {
            await settle(page, "/ro");
            const band = page.locator('section[aria-labelledby="projects-title"]');
            return {
              cards: await band.locator(".product-card").count(),
              empty: await band.locator(".empty-band").count(),
            };
          },
          (value) => value.cards === 0 && value.empty > 0,
          { attempts: 4 },
        );

        console.log(
          `\n      emptied ${ids.length} documents: ro ${ro.passes} pass(es)/${ro.ms} ms, en ${en.passes}/${en.ms} ms; home band honest after ${homeBand.passes} pass(es)`,
        );
      } finally {
        await setStatus("published");

        const back = await poll(
          "republish",
          async () => ({ html: await fetchPage("/ro/projects") }),
          ({ html }) => renderedCards(html) === ids.length,
          { attempts: 20, gap: 2_000 },
        );

        const statuses = (await cmsJson("/projects?limit=100&depth=0&draft=true&locale=en")).docs ?? [];
        const drafts = statuses.filter((doc) => doc._status !== "published");
        if (drafts.length) {
          throw new Error(`${drafts.length} documents were left unpublished: ${drafts.map((doc) => doc.slug).join(", ")}`);
        }
        console.log(`      republished ${ids.length} documents, index back after ${back.passes} pass(es)/${back.ms} ms`);
      }
    },
    300_000,
  );
}

await suite.checkNoConsoleErrors();

suite.finish();
await suite.browser.close();
