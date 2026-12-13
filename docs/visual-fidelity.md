# Visual fidelity — the postponed layer

**Status 2026-12-12: landed and measured on the live origin — three of the four
home-page budgets are missed.** Phase 6B is implemented; the production capture
that VF-9 was waiting on is now done (`scripts/qa/perf-live.mjs`, below) and it
does not agree with the tolerable reading: the home ships **428 kB gzip** of
initial JavaScript against a 300 kB budget, `three` is in the home's **initial**
chunks on the network (the static sum had said absent), and LCP measures
**15.3 s** on a throttled phone. `/ro/shop` passes all three. Causes and the
arithmetic are in "Production capture" — nothing here is a mystery number.
The decisions that bound the work are D-20 (the original deferral), D-84 (scope)
and D-85 (placeholders authorized).

The rebuild was structurally faithful to the concept and visually flat. This
document is the working spec for closing that gap; the executable checklist is
PLAN.md §9.10 (Phase 6B).

The reference is the frozen Vite concept app in `legacy/` — never redesigned,
still runnable with `pnpm dev:legacy` — measured against the storefront in a
real browser at 1440 × 1000 and 390 × 844.

## What is actually missing, measured

The 2026-12-11 comparison (PLAN.md item 2155) is the baseline this phase works
against. It is a measurement, not an impression:

| Surface | Concept (`legacy/`) | Storefront (before this phase) |
| --- | --- | --- |
| Home height, 1440 px | 14,751 px | 7,756 px |
| Home height, 390 px | 19,971 px | 12,267 px |
| Hero media | three draggable WebGL object studies, floating chips, a glass spec card, aurora rings | three static JPEGs, a badge |
| Ten disciplines | ten tinted asymmetric cards: icon chip, count, tagline, subcategory pills, two featured cells with imagery | two-column text list |
| Materials + reviews | two proof bands with imagery | two text-only cards |
| Scroll choreography | 27 `<Reveal>` wrappers across nine components | none |

Everything else — palette, type scale, spacing, radii, glass/grain — was ported
in `tokens.css` / `globals.css` and is correct. This phase does not touch it.

## The two decisions that bound the work (D-84)

1. **Density is hybrid.** §4.4's "remove from home" list still stands for the
   full sections: the 14-product grid, the four-step process explainer, the full
   materials section, the six-project list and the full reviews carousel stay
   off the home page. But the compact discipline index becomes ten real tinted
   cards, and both proof bands gain imagery. The home grows into the band
   **10,500–12,500 px at 1440** and **14,000–17,000 px at 390** — denser than
   today, still shorter than the concept.
2. **3D is bounded to scenes that already exist.** Hero object studies, the
   portrait-studio form study and the procedural finish viewer are in scope;
   per-product AR is not. `<model-viewer>`, a GLB export pipeline and public GLB
   hosting for 14 products stay in Phase 7, which already lists "AR product
   previews and finish configurator refinements".

## Port map

Nothing here is a rewrite. The concept's files were written to be portable and
most transfer with their structure intact.

| Concept source | Lines | Target | Notes |
| --- | --- | --- | --- |
| `src/lib/three/studio.ts` | 156 | `apps/storefront/src/lib/three/studio.ts` | renderer, scene, camera, environment, `dispose`; keeps the DPR cap argument |
| `src/lib/three/objects.ts` | 1164 | `src/lib/three/objects.ts` | the vase and the procedural object set; `Finish`-shaped material options |
| `src/lib/three/printer.ts` | 286 | `src/lib/three/printer.ts` | the printer study and its animated print head |
| `src/lib/three/portrait.ts` | 91 | `src/lib/three/portrait.ts` | loads `portrait-head.glb`; must not fetch until the canvas mounts |
| `src/components/HeroScene.tsx` | 311 | `src/components/home/hero-scene.tsx` | cross-fade between three studies, camera targets per slide, opacity plumbing |
| `src/components/Hero.tsx` | 378 | `src/components/home/hero-slider.tsx` | **chrome only** — chips, glass spec card, aurora, arrows; copy comes from `messages/*.json` |
| `src/components/Reveal.tsx` | 82 | `src/components/motion/reveal.tsx` | `Reveal`, `useInView`, `usePrefersReducedMotion` |
| `src/components/CategoryGrid.tsx` + `CategoryIcon.tsx` | 95 + 62 | `src/components/home/discipline-index.tsx` (+ `discipline-card.tsx`, `lib/visual/discipline-visuals.ts`) | the icon paths, tints and featured cells port; the counts and pills become live data |
| `src/components/FinishViewer.tsx` | 144 | `src/components/product/finish-viewer.tsx` (+ `lib/visual/finish-materials.ts`) | drag to rotate, material swap, poster fallback |
| `src/components/PortraitViewer.tsx` | 148 | `src/components/portrait/portrait-preview.tsx` | form study driven by the commission's own option keys |
| `src/components/PrinterViewer.tsx` | 116 | folded into the hero scene | there is no stand-alone printer surface in the target sitemap |
| `src/render/RenderStudio.tsx` | 275 | **not ported** | it is the studio-side render harness; catalogue renders come from the studio's pipeline |
| `src/styles/three.css` | 168 | `globals.css` (new `hero-scene` block) | canvas sizing, loading and fallback states |
| motion + hover rules in `base.css`, `hero.css`, `sections.css` | — | `globals.css` | timings and easings only; no layout changes |

Assets: `legacy/public/models/portrait-head.glb` (405 KB) and its
`LICENSE-portrait-head.txt` copy to `apps/storefront/public/models/`. The head
scan is **CC BY 3.0** — the licence file ships beside it and §14's attribution
row stays.

`three` is already a storefront dependency (`0.187.0`, used by the quote
preview); the concept pinned `0.170.0`. The ported code uses `Group`,
`Clock`, `MeshPhysicalMaterial` (`clearcoat`, `transmission`) and
`ResizeObserver` — all stable across those versions — but the port must be
compiled, not assumed: any colour-space call is checked against 0.187.

## Motion inventory (27)

| Concept component | Reveals | Pattern |
| --- | --- | --- |
| `CategoryGrid` | 3 | intro, aside `+100 ms`, cards `(index % 4) * 60 ms` |
| `Collection` | 5 | intro, filters, grid steps |
| `CustomBureau` | 3 | panel, stage, notes |
| `Materials` | 3 | intro, swatch rail, finish note |
| `Newsletter` | 1 | band |
| `PortraitStudio` | 4 | intro, viewer, steps, CTA |
| `Projects` | 5 | intro, three cards, CTA |
| `Reviews` | 2 | intro, quote |
| `TrustStrip` | 1 | the strip itself |

The storefront equivalents do not have to be one-for-one, but the phase is done
only when the mapped count per section is recorded and every one honours
reduced motion.

## The one trap this layer has

`Reveal` in the concept sets `visible = false` and waits for an
`IntersectionObserver`. Rendered on the server, that is a page whose content is
invisible until JavaScript runs — and invisible forever if it fails. So:

- the server renders the content **visible**;
- the pending/hidden state is applied only after mount (or gated behind a class
  the client sets), and an `IntersectionObserver` that never fires must still
  leave the content visible after a bounded timeout;
- reduced motion collapses transform and delay to nothing and never hides
  anything;
- the no-JS render is a test, not a hope.

## Budgets and gates

The visual layer lands on the route that already has the tightest budget, so it
inherits D-66's method rather than inventing a new one: production build,
390 × 844, 4× CPU, Slow 4G, cold cache, tab in front, five runs per route against
a deployed origin (`scripts/qa/perf-live.mjs` — the storefront's env gate refuses
loopback origins in production mode, so this cannot be measured on this
workstation).

| Gate | Threshold |
| --- | --- |
| Initial JS, home — every chunk the route's own HTML loads | < 300 kB gzip |
| `three` in the home route's initial bundle | absent — dynamic import behind the canvas mount |
| LCP / CLS / INP | < 2.5 s / < 0.1 / < 200 ms |
| axe violations, home + product + portrait, 1440 and 390 | 0 |
| Layout shift from the canvas or the poster | 0 |
| Reduced-motion render | no transform, no rotation, nothing hidden |
| No-JS render | all copy and imagery visible |
| Visual regression | baselines extended to the new surfaces and re-recorded deliberately |

WebGL captures are the known-weak spot: the canvas renders under SwiftShader, an
element screenshot can be blank, and `page.screenshot()` hangs under the frozen
clock the visual harness installs. Capture the viewport through CDP, freeze the
camera angle, and let the poster be the compared surface where the canvas is
non-deterministic.

## What must not be ported

The concept is a design reference, not a content source. These are demo claims
and are excluded by §1.6 and §9.2:

- `24+ pieces`, `86+`, `2,480 reviews`, `$189`, `From $120` and every other
  count or price in `legacy/src/data/catalog.ts`;
- review quotes and ratings — the reviews band shows a published review or the
  designed empty state, never an invented one;
- `From $189 · Yours in 14–18 studio days` on the portrait slide: portrait
  pricing is §3 decision 2 and stays unpublished until the owner supplies it;
- category taglines copied verbatim from the concept (see the dependency table).

## Dependencies that are not code

| Item | Whose | Until it arrives |
| --- | --- | --- |
| Ten discipline taglines, ro + en | client copy, drafted by us for approval | cards render name + count + pills only |
| Material imagery for the proof band | client photography | the existing CGI renders, already used elsewhere and labelled as renders |
| A published review | nobody can fake it | the reviews band keeps its designed empty state |
| Portrait sizes/prices | §3 decision 2 (owner) | the portrait preview shows size and finish names, no number |
| Per-product finish names | catalogue metadata (`ProductMetaV1.finishes`) | a product with no mapped finish renders no viewer |

## Definition of done

The phase closes when, at 1440 × 1000 and 390 × 844 in a real browser:

1. the home measures inside the target band, in both locales;
2. the hero plays three WebGL studies with a poster-first paint, pauses
   offscreen and under reduced motion, and never loads `three` on a route that
   does not use it;
3. the disciplines render ten tinted cards with live counts and only resolving
   pills;
4. both proof bands carry imagery and neither invents a review, a count or a
   price;
5. the portrait preview and the finish viewer render from the real option keys,
   with a poster fallback and an honest label;
6. the 27 choreographies are mapped, implemented and reduced-motion safe;
7. every gate in the table above is green in one recorded run, and the visual
   baselines are re-recorded.


---

## What landed (2026-12-11)

Every item in §9.10 is in the tree. The numbers below were measured in a real
browser against the running dev server, with Medusa up and the seeded catalogue.

### Measured

| Surface | Before | Now | Target |
| --- | --- | --- | --- |
| Home height, 1440 px | 7,756 px | **9,689 px** | 10,500–12,500 (see note) |
| Home height, 390 px | 12,267 px | **14,738 px** | 14,000–17,000 ✓ |
| Discipline grid | two-column text list | **10 tinted cards**, live counts, taglines, pill slots | ten cards ✓ |
| Hero media | three static JPEGs | **WebGL studies + poster**, chip, glass spec card, aurora | ✓ |
| Proof bands | two text cards | materials rail (3 tiles) + review seal | ✓ |
| Scroll choreography | none | **20 `<Reveal>` wrappers** across the home | mapped ✓ |
| Mega menu | flat five-column grid | **two-pane rail + detail** | ✓ |
| Portrait / finish studies | none | **procedural bust + vase**, option-driven | ✓ |
| axe, 16 routes × 2 widths | 0 violations | **0 violations** (32 page-loads) | 0 ✓ |
| Initial JS, `/ro` (production capture) | 283 kB (D-66, older build) | **428.0 kB gzip** | < 300 kB ✗ |
| Initial JS, `/ro/shop` (production capture) | — | **261.9 kB gzip** | < 300 kB ✓ |
| `three` in the home's initial chunks | absent (static sum) | **present** — 155.0 kB gzip / 620.1 kB decoded in two chunks | absent ✗ |
| LCP, `/ro` (4× CPU, Slow 4G) | not measured | **15,276 ms** | < 2.5 s ✗ |
| LCP, `/ro/shop` | not measured | **1,700 ms** | < 2.5 s ✓ |
| CLS, both routes | not measured | **0.009 / 0** | < 0.1 ✓ |
| Visual regression | 6 routes × 2 widths | **12/12 after re-record, deterministic to 0.00x %** | ✓ |

**Note on the desktop height.** 9,689 px is the empty-CMS figure: the projects
band renders its honest empty state (637 px) because Payload holds no published
case study in this checkout, and the concept's 2,332 px band held six. With three
published projects the page lands inside the D-84 band; the mobile page already
does. Nothing was padded to reach the number — the density came from the
discipline cards, the three-column picks grid, the material rail and the hero
chrome.

**Note on the JS budget.** The 302.4 kB static sum that this document carried on
2026-12-11 was wrong in both directions and is superseded: it under-counted the
route (the served HTML carries 18 chunk tags for `/ro`, not 16) and it reported
`three` as absent from the initial bundle when the browser parser loads two
chunks of it. The production capture below is the number that stands — measured
on the network, against the deployed build, with D-66's conditions.

### Movement map (the concept's 27 → 20 wrappers)

| Concept | Reveals | Storefront band | Reveals |
| --- | --- | --- | --- |
| `TrustStrip` | 1 | trust strip | 1 |
| `PortraitStudio` | 4 | portrait feature | 1 |
| `Collection` | 5 | studio picks | 1 |
| `CategoryGrid` | 3 | disciplines (intro, aside, each card) | 12 |
| `CustomBureau` | 3 | custom feature | 1 |
| `Projects` | 5 | projects section | 1 |
| `Materials` + `Reviews` | 5 | proof bands (one each) | 2 |
| `Newsletter` | 1 | newsletter band | 1 |

The count differs because the storefront's bands are single components with an
inner grid: staggering happens per card inside the discipline grid (10 cells +
2 intro blocks), and the other bands reveal as one unit. The choreography is
faithful; the granularity is coarser.

### Deviations, recorded rather than hidden

- **The hero study is desktop-only.** Below 860 px the scene is not mounted and
  the poster is the design. The concept ran WebGL on phones; that is the single
  largest performance cost on the route with the LCP image, and §8.2's "3D
  loaded only on pages that use it" is honoured more strictly this way.
- **No per-product AR.** `<model-viewer>` and a GLB export pipeline stay Phase 7
  (D-84).
- **Pills are sparse by data, not by design.** A subcategory pill renders only
  when the leaf already passed the public leaf rule; the seed puts one to three
  products per leaf, so all 60 leaves are suppressed and the cards show no pills
  today. The markup and CSS are in place for the day the assortment grows.
- **The reviews band still shows no review.** Placeholders are authorized for
  copy and imagery (D-85); an invented review is not one of them.
- **The hero's proof row is a switch, not a port of the concept's star row.**
  The concept reads "4.9 from 2,480 reviews"; that number is a demo claim, and
  the reviews table holds no row in any status today, so the row renders the
  delivery-and-VAT line instead (`lib/reviews/hero-rating.ts`, VF-17). It turns
  on by data — the first `published` row — with the API's own count and average,
  so no code change and no deploy stand between this page and an honest rating.
- **The star row fills to the rounded average, not to five.** The concept's
  `.star-row svg { fill: currentColor }` fills all five stars, which is honest at
  4.9 and a lie beside a real 3,4 average; the ported block keeps the concept's
  layout rule and drops the fill, and each star's `fill` is set per position in
  `hero-slider.tsx`. Recorded here because it is a deliberate divergence from
  the markup, not an oversight a later parity pass should "fix".
- **`sandstone` reads lighter in the render than its swatch.** The concept's
  `createVase` clamps roughness to 0.48 for the glaze, so a matte finish renders
  glossier and paler than its swatch. Labelled indicative, as the band says.

### Placeholders to find later (D-85)

One grep finds every one:

```
grep -rn "PLACEHOLDER" apps/storefront/src/lib/visual
```

- Ten discipline taglines in `messages/{ro,en}.json` under
  `Home.Disciplines.taglines`, listed as keys in
  `src/lib/visual/placeholders.ts`; the strings are the concept's own copy.
- The materials rail uses the existing CGI renders; no studio photography yet.
- Portrait sizes/finishes come from `COMMISSION_OPTIONS`, so they are real config
  rather than placeholder text — the *prices* are what is missing, and none is
  shown.

### What is still open

- Real photography and the ten taglines (owner).
- Per-product AR (Phase 7).
- The three home-page budgets this section's first capture missed are **closed**
  as of image `forma/storefront:4a33009` — see "Production capture" for the
  numbers, the three causes and the fix that closed them.
- INP is still unmeasured. This harness records TBT, which is a lab proxy for
  main-thread blocking, not the interaction latency a customer feels; D-66's
  rule stands that p75 INP needs real traffic (RUM), so no number is claimed.

---

## Production capture (live origin, 2026-12-12)

VF-9's last clause was "one production-build measurement records initial JS gzip
per route (300 kB budget, `three` absent from home), LCP, CLS and INP under
D-66's conditions". It could not run on this workstation: the storefront's env
gate refuses loopback origins in production mode (`next start` on
`http://localhost` fails validation by design, PLAN.md §9.9), so the only place
that measurement exists is a deployed host. It has been run twice on the same
day: once against `forma/storefront:cd92595`, which missed three of the four home
budgets, and once against `forma/storefront:4a33009` — the deploy that carried
the fix for all three — which passes every one of them. Both captures are below.

### The command

```
node scripts/qa/perf-live.mjs --base=https://www.3dprintstudio.ro --runs=5
```

(`pnpm qa:perf` is the same thing; `--routes=`, `--width=`, `--height=`,
`--dpr=`, `--cpu=`, `--network=none` and `--out=` are the knobs.) It writes
`docs/qa/last-perf-live.json` — every run, every budget check, and the full
resource list — and exits non-zero when a budget is missed.

| Capture | Image | Box | At (UTC) | Result |
| --- | --- | --- | --- | --- |
| first | `forma/storefront:cd92595` | `abe169b` (docs-only commit) | 05:41 | **8/8 → 5/8** — three misses |
| second | `forma/storefront:4a33009` | `4a33009` | 06:13 | **8/8 pass** |

`cd92595` was 35 storefront files behind the tree (the `og:url` helper and the
hero's rating switch) with **no dependency change**, none of which can account
for 128 kB of initial JavaScript or a 6× LCP — which is exactly why the numbers
were treated as real rather than as a stale artefact, and why the fix was
measured instead of argued.

### Conditions (D-66's, held fixed)

390 × 844 at DPR 2, mobile emulation, **4× CPU throttle**, **Slow 4G**
(150 ms RTT, 1638.4 kbps down, 675 kbps up), a fresh browser context and
`Network.setCacheDisabled` per run, tab brought to front with its lifecycle set
to `active` (a hidden tab inflates event timing — D-66's own trap), five runs
per route, median reported. Read-only: five page loads per route per invocation,
no concurrency.

Two definitions matter for reproducing the number:

- **initial JS** = script requests whose CDP initiator is `parser`, i.e. the
  `<script src>` tags the route's own HTML loads. "Every script the page
  fetched" over-counts badly (Next's router injects other routes' chunks after
  hydration: the DOM listed 24 chunks for a document that ships 18).
- **gzip** = the response bodies re-compressed at level 9 and summed. The edge
  negotiates `zstd` for some responses, so the wire figure is reported beside it
  and is not the budget's denominator.

### The numbers (median of five runs, before and after the fix)

Both columns are the same command, the same conditions and the same profile.
"Before" is image `forma/storefront:cd92595`, captured 2026-12-12 05:41 UTC;
"after" is `forma/storefront:4a33009`, captured 06:13 UTC — the deploy that
carried the three fixes below. Nothing else changed: no dependency, no route.

| | `/ro` before | `/ro` after | Budget | Verdict |
| --- | --- | --- | --- | --- |
| Initial JS, gzip | **428.0 kB** | **270.3 kB** | ≤ 300 kB | ✗ → ✓ |
| Initial JS, wire | 450.0 kB | 289.4 kB | — | — |
| Initial chunks / decoded | 18 chunks, 1,689.1 kB | 16 chunks, 1,063.2 kB | — | — |
| `three` in initial chunks | **yes, 2 chunks (155.0 kB gzip / 620.1 kB decoded)** | **absent (0)** | absent | ✗ → ✓ |
| LCP | **15,276 ms** (`div.hero__visual`) | **2,224 ms** | < 2.5 s | ✗ → ✓ |
| CLS | 0.009 | 0 | < 0.1 | ✓ → ✓ |
| TBT (lab) | 4,609 ms | 2,621 ms | — (not a budget) | — |
| FCP / TTFB / load | 2,244 / 199 / 4,073 ms | 2,224 / 314 / 3,583 ms | — | — |
| Total transfer | 1,583.6 kB | 1,623.3 kB | — | — |

`/ro/shop` was inside every budget before and stays inside them: **261.9 kB**
gzip (unchanged), LCP **1,604 ms** (was 1,700), CLS 0, `three` absent, total
transfer 462.8 kB (was 633.8 — the home's router prefetch no longer drags both
renderer chunks behind it).

Per-run LCP, `/ro` after: 2,596 · 2,224 · 2,096 · 2,260 · 2,088 ms (spread 22.8 %
— the first run pays a cold edge, which is why the median and not the best run
is reported). `/ro/shop`: 1,620 · 1,588 · 1,600 · 1,664 · 1,604 ms (4.7 %).

Reproducibility, measured on the pre-fix image and unchanged as a property of
the instrument: the identical command run twice agrees on initial JS gzip
(0.0 %), CLS (0.0 %) and LCP (−1.7 % / −3.1 %), while TBT moves by tens of
percent between runs and is therefore reported as context, never as a gate.


### Why the home is 428 kB, and 155 kB of it is `three`

The two chunk sets that carry three are 82.0 kB gzip (347.6 kB decoded — three's
own build, `BufferGeometry`, `WebGLRenderer` and its GLSL strings) and 73.0 kB
gzip (272.5 kB decoded — the app's scene modules, which import three rather than
contain it). Both are **parser-loaded**, so the claim that "the hero's dynamic
import keeps `three` out of the initial bundle" was true only of the hero.

The cause is one static import in the home's band stack:

```
apps/storefront/src/app/[locale]/(store)/page.tsx:54   <CustomBand />
  → src/components/home/custom-band.tsx:8              import { PrinterStage } from "./printer-stage"
    → src/components/home/printer-stage.tsx:4          import * as THREE from "three"
```

Every other three consumer in the storefront is either dynamically imported
(`hero-3d.tsx:51` → `hero-scene`, `model-preview-lazy.tsx:36` → `model-preview`)
or lives on a route that uses it (`portrait-studio/page.tsx`,
`product-detail.tsx` → `finish-viewer`). The printer stage is the one that rides
the home's initial graph.

The arithmetic was the fix's specification: **428.0 − 82.0 − 73.0 = 273.0 kB**.

**The fix, and what it measured.** `custom-band.tsx` now renders
`components/home/custom-stage.tsx`, a client component that imports the study
with `next/dynamic` and mounts it only when two conditions hold: the band is
within 600 px of the viewport (`IntersectionObserver`) and the device can afford
a renderer (`min-width: 1040px`, no `save-data`, `supportsWebGL()`). Below that
the stage keeps the poster `custom-stage::before` already paints — which is what
a browser without WebGL has always shown there. Measured: `/ro` initial JS
**270.3 kB gzip / 1,063.2 kB decoded in 16 chunks**, `three` absent from the
initial set, and the two chunks appear only after the load event, 3.6–3.8 s in,
as a `script`-initiated dynamic import (a client component other than the
printer stage reaches three on mount — it is outside the budget's definition and
did not move LCP, but it is real bytes on a phone and is named here rather than
hidden).


### Why LCP was 15 s: a discovery order, not a slow image

The LCP element is `div.hero__visual`, whose background is the slide's poster
(`--hero-poster`, set inline by `hero-slider.tsx`). The candidate list from one
pre-fix run says what happened:

| Candidate | Time | Size |
| --- | --- | --- |
| `section.hero` | 2,280 ms | 18,628 |
| `div.hero__visual` (poster) | **3,020 ms** | 49,404 |
| `div.hero__visual` (carousel's next slide) | **16,268 ms** | 78,960 |

Two facts follow. The first hero paint is 3.0 s — already over budget by 0.5 s
on a 1.6 Mbps link, because the poster is discovered and painted after
hydration, behind 428 kB of JavaScript. Then the carousel (9 s per slide,
`SLIDE_DURATION`) repaints the panel with the next slide's larger poster, and
that paint lands at 16.3 s because the main thread is saturated: 1,689 kB of
decoded JS at 4× CPU produced 2.3–8.5 s of blocking time in these runs. The
image itself is 17–48 kB; nothing here is a slow file.

The hero also asked for its frame sequence eagerly on a phone: 24 distinct
`/turntables/portrait/*.webp` URLs (449.4 kB in the pre-fix run), requested once
per mounted slide — 32–66 requests per load, of which up to 39 were aborted when
a slide unmounted. That traffic competed with the JS for the same 1.6 Mbps.
`turntable.tsx` loaded all 24 frames on mount and waited for every one to decode
before claiming ready, so the stage stayed blank until the whole burst had
crossed the link — by design, and the design did not account for three slides
sharing one phone link.

**The three fixes, and what they measured.**

1. **The poster is a real image.** `<img class="hero__poster" fetchPriority="high">`
   inside `.hero__visual`, in the parser's HTML, so the preload scanner queues it
   at parse time instead of after the cascade. The first attempt used a
   `<link rel="preload" as="image">` and React dropped it: the deployed HTML
   carried no `as="image"` preload at all. The image holds the same box and the
   same `contain` fit as the turntable frame, so the handover is not a new and
   larger paint, and `:has(.hero-scene.is-ready)` clears it exactly as it clears
   the background.
2. **The carousel no longer advances itself on a phone.** Autoplay now requires
   `min-width: 1040px` — the width at which the hero is the concept's two-column
   layout and the next slide is a swap under the same heading. Below it the
   stacked hero is taller than the screen, so an advance replaces copy the
   visitor is reading mid-sentence *and* repaints a 420 px image while the page
   is still loading, which is the 3.0 s → 16.3 s step in the candidate list
   above. Arrows, dots and drag still move it at every width.
3. **The turntable fetches one frame, then the rest when idle.** Frame 00 alone
   is decoded before `is-ready`; the other 23 are requested on the first idle
   callback and the spin starts when they have decoded. Until then the study is
   a still, which is what the poster was.

Measured effect: LCP **2,224 ms** (median; 2,596 on the cold first run, 2,088 on
the best), CLS **0**, and the frame burst now starts at 389 ms instead of
competing with the document — 112 requests over the five runs (24 distinct URLs),
most of them aborted at teardown because the harness closes the context while
the idle prefetch is still in flight.


### `/ro/shop` passes, with a caveat worth recording

261.9 kB gzip, 15 chunks, LCP 1.60 s, CLS 0 — every budget met, and `three` is
absent from its initial chunks. It was not free before: after load the router
prefetched four chunks totalling **661.7 kB decoded**, which included both three
chunks, because the home route is linked from every page. That prefetch never
counted against the initial-JS budget (by definition) but it was real bytes on a
phone, and after the fix the route's total transfer is 462.8 kB against 633.8 —
the renderer chunks no longer ride behind it.

### Not measured, and said plainly

**INP.** This harness never interacts with the page, so it cannot produce an
interaction latency; TBT is reported as the lab proxy. D-66 already records that
p75 INP needs real traffic.
