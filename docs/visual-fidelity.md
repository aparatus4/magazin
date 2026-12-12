# Visual fidelity — the postponed layer

**Status 2026-12-11: landed.** Phase 6B is implemented and measured; the results,
the deviations and the open measurement are below in "What landed". The
decisions that bound it are D-20 (the original deferral), D-84 (scope) and D-85
(placeholders authorized).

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
inherits D-66's method rather than inventing a new one: production build
(`next start`), 390 × 844, 4× CPU, Slow 4G, cold cache, tab in front, two runs.

| Gate | Threshold |
| --- | --- |
| Initial JS, home (excluding the lazy 3D chunk) | < 300 kB gzip |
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
| Initial JS, `/ro` | 283 kB (D-66 network method) | **302.4 kB** static sum of 16 chunks | < 300 kB (method caveat below) |
| `three` in the home's initial chunks | absent | **absent** (dynamic import) | absent ✓ |
| Visual regression | 6 routes × 2 widths | **12/12 after re-record, deterministic to 0.00x %** | ✓ |

**Note on the desktop height.** 9,689 px is the empty-CMS figure: the projects
band renders its honest empty state (637 px) because Payload holds no published
case study in this checkout, and the concept's 2,332 px band held six. With three
published projects the page lands inside the D-84 band; the mobile page already
does. Nothing was padded to reach the number — the density came from the
discipline cards, the three-column picks grid, the material rail and the hero
chrome.

**Note on the JS budget.** The 302.4 kB is the gzip sum of every `<script src>`
in the prerendered `/ro` shell, measured statically from the build output; D-66's
283 kB came from a network capture on a production build under throttling. The
two are not the same method, so this is not yet a proven regression — but it is
also not proven clean. A production-mode capture is blocked locally by the
storefront's env gate (production requires HTTPS origins), which is the same
reason `next start` cannot verify routes on this checkout. Re-measure with
D-66's method on staging before treating the budget as met.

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

- A production-mode JS/LCP/CLS capture (blocked by the env gate locally; run on
  staging).
- Real photography and the ten taglines (owner).
- Per-product AR (Phase 7).
