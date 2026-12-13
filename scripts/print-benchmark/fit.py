#!/usr/bin/env python3
"""Fit the print-time law from the benchmark sheet.

The sheet (`fisa-masuratori.csv`) carries, per part, the geometry the price book
already knows (volume) plus one thing it does not (surface area), and the time
the printer actually took. This script fits

    T[s] = a · V[cm3] + b · A[cm2]

least squares, no intercept (fixed overheads are minutes; the prints here are
tens of minutes, and an intercept fitted from five points would mostly absorb
noise). It then says what the current one-coefficient book gets wrong, and
prints the estimator it should carry instead.

It refuses to fit from fewer than three timed parts: two points fit any two
coefficients perfectly, so a two-point fit would look perfect and mean nothing.

Usage:
    python3 scripts/print-benchmark/fit.py docs/pricing/benchmark-fdm-2026-12/fisa-masuratori.csv
"""

from __future__ import annotations

import csv
import json
import sys
from pathlib import Path

import numpy as np

MIN_POINTS = 3

# Nominal PLA density from the price book (`price-book-v1-fdm.json`), used only
# to turn the sheet's grams into a share of solid. A spool's real density wins
# over any table; 1.24 against 1.27 moves the factor by 2%.
DENSITY_PLA = 1.24


def load(path: Path) -> list[dict]:
    rows = []
    with path.open(encoding="utf-8", newline="") as fh:
        for raw in csv.DictReader(fh):
            t = (raw.get("timp_real_printer_min") or "").strip()
            if not t:
                continue
            grams = (raw.get("filament_g") or "").strip()
            rows.append({
                "id": raw["piesa_id"],
                "volume_cm3": float(raw["volum_cm3"]),
                "area_cm2": float(raw["suprafata_cm2"]),
                "seconds": float(t) * 60.0,
                "layer_mm": (raw.get("strat_mm") or "").strip(),
                "infill": (raw.get("umplere_procent") or "").strip(),
                "grams": float(grams) if grams else None,
            })
    return rows


def fill_factors(rows: list[dict], density: float) -> list[dict]:
    """grams ÷ (geometric volume × density) — the share of a solid part that the
    printer actually lays down. The price book charges material as if this were
    1.00, so this number is what the material line should be multiplied by."""
    out = []
    for r in rows:
        if r["grams"] is None:
            continue
        solid_g = r["volume_cm3"] * density
        out.append({**r, "solid_g": solid_g, "fill": r["grams"] / solid_g})
    return out



def fit(rows: list[dict]) -> dict:
    X = np.array([[r["volume_cm3"], r["area_cm2"]] for r in rows])
    y = np.array([r["seconds"] for r in rows])
    (a, b), *_ = np.linalg.lstsq(X, y, rcond=None)
    pred = X @ np.array([a, b])
    resid = y - pred
    ss_res = float((resid ** 2).sum())
    ss_tot = float(((y - y.mean()) ** 2).sum())
    return {
        "a_seconds_per_cm3": a,
        "b_seconds_per_cm2": b,
        "r2": 1.0 - ss_res / ss_tot if ss_tot else float("nan"),
        "max_abs_error_min": float(np.abs(resid).max() / 60.0),
        "rows": [{**r, "predicted_s": float(p), "residual_s": float(e)}
                 for r, p, e in zip(rows, pred, resid)],
    }


def main() -> None:
    path = Path(sys.argv[1] if len(sys.argv) > 1 else
                "docs/pricing/benchmark-fdm-2026-12/fisa-masuratori.csv")
    rows = load(path)
    if len(rows) < MIN_POINTS:
        raise SystemExit(
            f"{len(rows)} timed part(s) in {path}; need at least {MIN_POINTS}. "
            "Two points would fit any two coefficients perfectly.")

    layers = {r["layer_mm"] for r in rows} - {""}
    infills = {r["infill"] for r in rows} - {""}
    if len(layers) > 1 or len(infills) > 1:
        print(f"WARNING: the sheet mixes profiles — layers {sorted(layers)}, "
              f"infill {sorted(infills)}. A coefficient is only valid inside one "
              "profile; split the sheet per profile.\n")

    result = fit(rows)
    a, b = result["a_seconds_per_cm3"], result["b_seconds_per_cm2"]

    print(f"fitted on {len(rows)} parts  (no intercept)\n")
    print(f"  a = {a:7.3f} s/cm3   (interior: time per cm3 of solid material)")
    print(f"  b = {b:7.3f} s/cm2   (skin: time per cm2 of surface)")
    print(f"  R2 = {result['r2']:.4f}   worst residual = {result['max_abs_error_min']:.1f} min\n")

    print(f"  {'part':34s} {'V cm3':>8s} {'A cm2':>8s} {'real':>9s} {'model':>9s} {'error':>8s}")
    for r in result["rows"]:
        print(f"  {r['id']:34s} {r['volume_cm3']:8.2f} {r['area_cm2']:8.2f} "
              f"{r['seconds'] / 60:8.1f}m {r['predicted_s'] / 60:8.1f}m "
              f"{r['residual_s'] / 60:+7.1f}m")

    book = 66.375   # linear_v1 today
    print(f"\n  what the current one-coefficient book ({book} s/cm3) would say:")
    print(f"  {'part':34s} {'real':>9s} {'book':>9s} {'error':>9s}")
    for r in result["rows"]:
        wrong = book * r["volume_cm3"]
        print(f"  {r['id']:34s} {r['seconds'] / 60:8.1f}m {wrong / 60:8.1f}m "
              f"{(wrong - r['seconds']) / 60:+8.1f}m "
              f"({(wrong - r['seconds']) / r['seconds'] * 100:+.0f}%)")

    layer = sorted(layers)[0] if len(layers) == 1 else "unknown"
    infill = sorted(infills)[0] if len(infills) == 1 else None

    fills = fill_factors(rows, DENSITY_PLA)
    if fills:
        print("\n  material actually laid down (grams ÷ solid grams at "
              f"{DENSITY_PLA} g/cm3):")
        print(f"  {'part':34s} {'solid g':>8s} {'real g':>8s} {'fill':>6s}")
        for f in fills:
            print(f"  {f['id']:34s} {f['solid_g']:8.1f} {f['grams']:8.1f} "
                  f"{f['fill']:6.2f}")
        spread = max(f["fill"] for f in fills) - min(f["fill"] for f in fills)
        print(f"  spread {spread:.2f} — "
              + ("stable enough for one factor" if spread < 0.15 else
                 "too wide for one factor; it tracks geometry, not the material"))

    proposal = {
        "estimator": "area_volume_v1",
        "seconds_per_cm3": round(float(a), 3),
        "seconds_per_cm2": round(float(b), 3),
        "layer_height_reference_mm": float(layer) if layer != "unknown" else None,
        "infill_reference_percent": int(infill) if infill else None,
        "material_fill_factor": (round(float(sum(f["fill"] for f in fills) / len(fills)), 3)
                                 if fills else None),
        "fit": {"parts": len(rows), "r2": round(result["r2"], 4),
                "max_abs_error_min": round(result["max_abs_error_min"], 1)},
    }
    out = path.with_name("estimator-fit.json")
    out.write_text(json.dumps(proposal, indent=2) + "\n", encoding="utf-8")
    print(f"\n wrote {out}")
    print(" NOTE: the engine has no `area_volume_v1` kind yet and the snapshot "
          "carries no surface area;\n       the coefficient only becomes usable "
          "once both exist.")


if __name__ == "__main__":
    main()
