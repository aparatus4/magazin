# Visual baseline

The Vite concept storefront in `legacy/` is the design reference for the
Medusa + Next.js rebuild. It is preserved in Git at tag
`baseline-static-site` (commit `6fb1cf4`) and remains runnable from `legacy/`.

Do not redesign the storefront while porting it. Keep the warm ivory, sage,
and sand palette, the serif-italic accents, the generous whitespace, and the
premium editorial feel unless a redesign is explicitly approved in `PLAN.md`.

## What to compare

| Viewport | Size | Notes |
| --- | --- | --- |
| Desktop | 1440 × 1000 | Primary design reference |
| Mobile | 390 × 844 | Mobile-first layout and menu |

Capture these home sections on both viewports:

1. Hero (portrait slide)
2. Trust strip
3. Portrait Studio
4. Category grid
5. Collection
6. Custom bureau
7. Materials
8. Projects
9. Reviews
10. Newsletter
11. Footer

During parity work, also compare the interactive overlays manually: mega menu,
search, quick view, cart drawer, project brief modal, and the mobile menu.

## Capturing screenshots

Start the legacy dev server, then run the capture script:

```powershell
pnpm dev:legacy
node scripts/capture-baseline.mjs
```

Screenshots are written to `shots/baseline/` and are intentionally ignored by
Git. The script uses Chrome or Edge through `scripts/browser-path.mjs`; set
`CHROME_PATH` if the browser is installed elsewhere.

## Caveats

- The 3D hero is WebGL. It renders in headless Chrome with SwiftShader, but
  element screenshots of the canvas can be blank. Use viewport screenshots.
- Full-page screenshots of the long home page duplicate sticky headers and
  overlays. Use section/viewport screenshots instead.
- Wait for fonts and the 3D scene before comparing; the capture script waits
  for network idle plus two seconds.
- The current copy still contains demo claims (`86+`, `2,480 reviews`,
  `$189`). Those are not design requirements and must not be ported as facts.
- CGI renders are launch placeholders. Real studio, people, and product
  photography is required before public launch.


## Since Phase 6B (2026-12-11)

The visual layer is no longer "compare against the concept and hope". These
surfaces now exist and are part of the comparison:

- **Hero** — three WebGL object studies over their posters, a floating chip, a
  glass spec card and the aurora. The canvas is decorative; the poster beneath it
  is the image the visual suite compares.
- **Ten tinted discipline cards** — icon chip, live count, tagline, pill slots;
  the two featured cells carry imagery.
- **Proof bands** — a three-tile materials rail and the review seal.
- **Mega menu** — the concept's two panes: discipline rail + detail pane.
- **Portrait and finish studies** — procedural bust (sizes 18/24/32, matte or
  satin) and the vase finish viewer.

Two capture rules were added to `scripts/e2e/visual.mjs` because of this layer:

1. The live canvas is hidden and the poster forced visible — a WebGL surface
   paints when its geometry resolves, and an element capture of a canvas can be
   blank (SwiftShader), so the compared surface is the poster.
2. `.reveal` wrappers are forced visible — a band caught mid-fade is a capture
   race, not a regression.

A baseline that fails after an intended change is still re-recorded deliberately
with `pnpm test:visual -- --update`, and a re-run must read 0.00x %.
