# The owner's two time measurements, and why they are different shapes

Both numbers come from the owner slicing a 20 × 20 × 20 mm cube (8 cm³) in his
own slicer at his own settings. They are the only two inputs the price engine
cannot read from an invoice, so they are recorded here with their arithmetic and
their dimension — the dimension is the part that matters.

## FDM — 8 min 51 s for the cube

```
531 s ÷ 8 cm³ = 66.375 s/cm³          (reference layer: 0.16 mm, his setting)
```

Volume is the right dimension for filament: the nozzle lays a fixed amount of
material per second, so time tracks how much plastic the part holds.

## SLA — 1 h 21 min 11 s for the cube, and "la rășină nu contează suprafața, ci doar înălțimea"

```
4871 s ÷ 20 mm = 243.55 s per mm of height
                  (at 0.05 mm layers that is 400 layers × 12.18 s/layer)
```

Height is the right dimension for resin: the machine exposes one whole layer at
a time, so a wide flat coin and a narrow tall figure of the same volume cost the
same to print if they are the same height. Pricing resin by cm³ would misprice
both ends — the tall piece would be sold at roughly half its machine time (288 cm³
× 66.375 s/cm³ would estimate 5.3 h where his slicer says 36.5 RON of machine time
at 3 RON/hour), and the flat piece slightly cheap as well.

## What this means for the engine

`QuotePricingEstimatorSchema` has exactly one shape — `linear_v1` with
`machine_seconds_per_cm3`. That shape cannot express the resin rule, so SLA needs
a second estimator kind:

```
{ "estimator": "per_height_v1", "machine_seconds_per_mm": 243.55,
  "layer_height_reference_mm": <his resin layer, still unknown> }
```

and the height comes from the parsed bounding box (the engine already receives
`bounds_mm`; the snapshot carries only `volume_cm3`, so re-verification at
conversion needs the height stored beside it). Until that exists, SLA cannot be
priced automatically and stays with a person — which is what `PROCESS_NOT_PRICED`
already does, because the published book is FDM-only.

## Still unknown, and each one blocks a different thing

| Missing | Blocks |
| :---- | :---- |
| the resin layer height the cube was sliced at | the estimator's reference, and any future change to it |
| the abbreviation strings for the three resins | the capabilities document (SLA labels are still `null`) |
| which post-processing rule stands (1 RON / 5 RON fixed, or FDM 0 and SLA 10 % of cost) | the book's `postprocess_minor`, and the per-process shape it forces |
| the layer height and infill of each of the three FDM pieces, and the profile real orders use | `infill_reference_percent`, and which coefficient is the production one |
| parts D and E | catalogue and portrait pricing, both optional |

## The benchmark that replaces the single measurement (2026-12-10)

The three FDM rates above cannot all be right, and the reason is structural: a
cube of side `s` has `V = s³` and `A = 6s²`, so its time per cm³ falls as it
grows. One coefficient can fit one size class, not the range. `T ≈ a·V + b·A`
fits the range, and `a`, `b` need parts that differ in `V/A`, not in profile.

`docs/pricing/benchmark-fdm-2026-12/` is that measurement, and it is **open**:

- five closed meshes generated from equations (`scripts/print-benchmark/generate_benchmark.py`,
  volume checked against the closed form for every box), three cubes at
  20/50/80 mm to separate `a` from `b`, a curved twisting column for the
  surface-dominated case, and a 1,5 mm-walled hollow cube for the light one;
- a profile the owner changes nothing in — Bambu Studio's own
  `0.16 mm Standard @BBL P2S`, which is already 0,16 mm / 2 walls / 15 % grid /
  no supports, so the measurement is reproducible without transcription;
- `fisa-masuratori.csv` for the slicer estimate, the printer's real time and the
  grams, and `scripts/print-benchmark/fit.py` to turn the sheet into `a` and `b`
  (it refuses fewer than three timed parts, because two points fit any two
  coefficients perfectly).

**The blocker this creates, recorded rather than discovered later:** the engine
has only `linear_v1`, and the snapshot carries `volume_cm3` but no surface area.
An `area_volume_v1` estimator needs `surface_area_cm2` beside it — a contract
change, not a number. If the fit returns `b ≈ 0`, the area term is not worth that
change and a single coefficient stands.

## The material line has the same defect, and a larger one (2026-12-10)

`material_minor = ceil(volume_cm3 × price_kg / 1000 × density)` — the engine
charges the plastic of a **solid** part. A part with 15 % infill and two walls
extrudes a fraction of that. On the current book (PLA 5.000 bani/kg, ρ 1,24,
2 RON/hour, 66,375 s/cm³, adaos 100 %, floor 50 RON):

| V | material | machine | base | price |
| ---: | ---: | ---: | ---: | ---: |
| 8 cm³ | 0,50 | 0,30 | 0,80 | 50,00 (floor) |
| 400 cm³ | 24,80 | 14,75 | 39,55 | 79,10 |
| 1.000 cm³ | 62,00 | 36,88 | 98,88 | 197,76 |

Material is **63 % of the base cost** on the large parts, and the same floor hides
it on the small ones. At the fill a 15 % infill part actually uses — a number the
benchmark's `filament_g` column measures rather than assumes — the 400 cm³ piece
falls to the floor and the 1.000 cm³ piece to ~101 RON, i.e. the same order of
error as the time coefficient, in the other direction and on the same rows.

**Recorded, not changed.** Whether the studio charges for solid plastic on purpose
(a cushion) or because nobody noticed is the owner's call, not the agent's; the
benchmark now measures the factor either way, and `fit.py` reports it per part and
says whether one factor is stable across geometry or not.


