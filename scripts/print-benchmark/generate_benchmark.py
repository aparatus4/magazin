#!/usr/bin/env python3
"""Generate the FDM time-calibration parts for the FORMA price book.

Why these shapes: the pricing engine currently multiplies one coefficient
(`machine_seconds_per_cm3`) by a part's geometric volume. Three measurements
made on the same machine disagree by 6x (66.4 / 23.5 / 10.8 s per cm3), because
print time has two terms:

    T ≈ a · V  +  b · A
        └ volume term: the interior, laid once    └ surface term: walls + skin, laid as an area

A cube of side s has V = s³ and A = 6s², so its time per cm³ is a + 6b/s·(10 mm/cm
inside the units) — i.e. it falls as the part grows, which is exactly the effect
that broke the single coefficient. Cubes at three sizes separate `a` from `b`.

Every shape here is written from an equation, so its volume and its surface area
are known to the millimetre and re-derivable; nothing is downloaded or traced.

Usage:  python3 scripts/print-benchmark/generate_benchmark.py [outdir]
"""

from __future__ import annotations

import csv
import json
import struct
import sys
from pathlib import Path

import numpy as np

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "docs/pricing/benchmark-fdm-2026-12")
STL_DIR = OUT / "stl"


# --------------------------------------------------------------------------- mesh

def mesh_stats(tris: np.ndarray) -> dict:
    """Volume, area and bounding box of a closed, outward-wound triangle soup."""
    v0, v1, v2 = tris[:, 0, :], tris[:, 1, :], tris[:, 2, :]
    vol = float(np.abs(np.einsum("ij,ij->i", v0, np.cross(v1, v2)).sum() / 6.0))
    area = float((0.5 * np.linalg.norm(np.cross(v1 - v0, v2 - v0), axis=1)).sum())
    pts = tris.reshape(-1, 3)
    lo, hi = pts.min(axis=0), pts.max(axis=0)
    return {
        "volume_mm3": round(vol, 1),
        "volume_cm3": round(vol / 1000.0, 3),
        "area_mm2": round(area, 1),
        "area_cm2": round(area / 100.0, 3),
        "bounds_mm": [round(float(x), 3) for x in (hi - lo)],
    }


def write_stl(path: Path, tris: np.ndarray, name: str) -> None:
    """Binary STL (Bambu Studio, every slicer)."""
    n = np.cross(tris[:, 1, :] - tris[:, 0, :], tris[:, 2, :] - tris[:, 0, :])
    norm = np.linalg.norm(n, axis=1, keepdims=True)
    n = np.divide(n, norm, out=np.zeros_like(n), where=norm > 0)
    header = f"FORMA time benchmark - {name}".encode()[:80].ljust(80, b" ")
    with path.open("wb") as fh:
        fh.write(header)
        fh.write(struct.pack("<I", len(tris)))
        for tri, nor in zip(tris, n):
            fh.write(struct.pack("<12fH", *nor, *tri[0], *tri[1], *tri[2], 0))


# --------------------------------------------------------------------------- parts

def quad(a, b, c, d) -> np.ndarray:
    """Two triangles for the quad a-b-c-d (counter-clockwise seen from outside)."""
    return np.array([[a, b, c], [a, c, d]], dtype=float)


def box(side: float, subdiv: int = 1, offset_z: float = 0.0, inward: bool = False) -> np.ndarray:
    """Solid cube, centred on XY, sitting on z = offset_z.

    Every face is built from an outward normal `n` and two axes `u, v` with
    cross(u, v) == n, so the winding is outward by construction (the signed
    volume below then adds up instead of cancelling).
    """
    h = side / 2.0
    n_sub = max(1, subdiv)
    g = np.linspace(-h, h, n_sub + 1)
    faces = [
        ((1, 0, 0), (0, 1, 0), (0, 0, 1)),
        ((-1, 0, 0), (0, 0, 1), (0, 1, 0)),
        ((0, 1, 0), (0, 0, 1), (1, 0, 0)),
        ((0, -1, 0), (1, 0, 0), (0, 0, 1)),
        ((0, 0, 1), (1, 0, 0), (0, 1, 0)),
        ((0, 0, -1), (0, 1, 0), (1, 0, 0)),
    ]
    tris = []
    for nrm, u_ax, v_ax in faces:
        if inward:
            u_ax, v_ax = v_ax, u_ax          # cross(v, u) == -n
        n_, u_, v_ = (np.array(a, float) for a in (nrm, u_ax, v_ax))
        centre = n_ * h + np.array([0.0, 0.0, offset_z])
        for i in range(n_sub):
            for j in range(n_sub):
                p = lambda a, b: centre + u_ * g[a] + v_ * g[b]
                tris.append(quad(p(i, j), p(i + 1, j), p(i + 1, j + 1), p(i, j + 1)))
    return np.concatenate(tris)


def hollow_box(side: float, wall: float, subdiv: int = 6) -> np.ndarray:
    """Closed shell: outer cube minus the inner cube, so the mesh volume is the
    plastic and not the air. This is the regime of vases, lithophanes and any
    hollow print — the one a volume-only coefficient overprices most."""
    outer = box(side, subdiv)
    inner = box(side - 2 * wall, subdiv, offset_z=wall, inward=True)
    return np.concatenate([outer, inner])


def spindle(height: float = 70.0, r_max: float = 12.0, waist: float = 5.0,
            n_theta: int = 160, n_z: int = 140, twist_deg: float = 45.0,
            squareness: float = 2.6) -> np.ndarray:
    """A curved, tapering, twisting column: the surface-dominated regime where
    acceleration and wall speed decide the time, not the volume.

    Superellipse cross-section (|x|/r)^n + (|y|/r)^n = 1 with a radius that
    narrows to a waist, rotated through `twist_deg` over the height. Slope is
    kept under 45 degrees, so it prints without supports.
    """
    t = np.linspace(0, 2 * np.pi, n_theta, endpoint=False)
    z = np.linspace(0, height, n_z + 1)
    ct, st = np.cos(t), np.sin(t)
    # superellipse unit contour
    e = 2.0 / squareness
    ux, uy = np.sign(ct) * np.abs(ct) ** e, np.sign(st) * np.abs(st) ** e
    rings = []
    for zi in z:
        r = r_max - waist * np.sin(np.pi * zi / height)
        ang = np.deg2rad(twist_deg) * zi / height
        ca, sa = np.cos(ang), np.sin(ang)
        x = r * (ux * ca - uy * sa)
        y = r * (ux * sa + uy * ca)
        rings.append(np.column_stack([x, y, np.full_like(x, zi)]))
    rings = np.array(rings)                                   # (n_z+1, n_theta, 3)
    tris = []
    for k in range(n_z):
        a, b = rings[k], rings[k + 1]
        a_next = np.roll(a, -1, axis=0)
        b_next = np.roll(b, -1, axis=0)
        for j in range(n_theta):
            tris.append(quad(a[j], a_next[j], b_next[j], b[j]))   # outward: cross(theta, z)
    # caps
    for ring, up in ((rings[-1], True), (rings[0], False)):
        centre = np.array([0.0, 0.0, ring[0, 2]])
        for j in range(n_theta):
            p, q = ring[j], ring[(j + 1) % n_theta]
            tris.append(np.array([[centre, p, q]] if up else [[centre, q, p]], float))
    return np.concatenate(tris)


# --------------------------------------------------------------------------- main

PARTS = [
    ("bench-1-cub-20mm", box(20.0), "cub plin 20 mm — punctul de referinta al listei"),
    ("bench-2-cub-50mm", box(50.0), "cub plin 50 mm — regimul mijlociu"),
    ("bench-3-cub-80mm", box(80.0), "cub plin 80 mm — regimul pieselor mari (~8 h la 0,16 mm)"),
    ("bench-4-detaliu-40x40x70", spindle(), "coloana curbata, rasucita, 40x40x70 mm — suprafata dominanta"),
    ("bench-5-gol-50mm-perete-1.5mm", hollow_box(50.0, 1.5), "cub gol 50 mm cu perete de 1,5 mm — regimul usor (vaze, litofanii)"),
]


def main() -> None:
    # A wrong winding cancels signed volume, so the arithmetic is checked against
    # the closed forms before anything is written.
    checks = [
        ("cub 20", mesh_stats(box(20.0))["volume_mm3"], 20.0 ** 3),
        ("cub 50", mesh_stats(box(50.0))["volume_mm3"], 50.0 ** 3),
        ("cub 80", mesh_stats(box(80.0))["volume_mm3"], 80.0 ** 3),
        ("cub gol 50/1.5", mesh_stats(hollow_box(50.0, 1.5))["volume_mm3"],
         50.0 ** 3 - 47.0 ** 3),
    ]
    for label, got, want in checks:
        # mesh_stats rounds to 0.1 mm3, hence the tolerance
        if abs(got - want) > 0.2:
            raise SystemExit(f"geometry check failed for {label}: {got} != {want}")
    print("geometry checks: volume == closed form for all four box parts\n")

    STL_DIR.mkdir(parents=True, exist_ok=True)
    facts = []
    for key, tris, note in PARTS:
        path = STL_DIR / f"{key}.stl"
        write_stl(path, tris, key)
        stats = mesh_stats(tris)
        stats.update({"id": key, "file": f"stl/{key}.stl", "note": note,
                      "triangles": int(len(tris))})
        facts.append(stats)
        print(f"{key:34s} V={stats['volume_cm3']:8.2f} cm3  A={stats['area_cm2']:8.2f} cm2  "
              f"{stats['bounds_mm']}  {stats['triangles']:5d} tris")

    (OUT / "geometry.json").write_text(
        json.dumps({"schema": "forma-print-benchmark/1", "parts": facts}, indent=2) + "\n",
        encoding="utf-8",
    )
    # The recording sheet is created once and never overwritten: it is where the
    # measurements land, and regenerating geometry must not erase them.
    sheet = OUT / "fisa-masuratori.csv"
    if not sheet.exists():
        with sheet.open("w", encoding="utf-8", newline="") as fh:
            w = csv.writer(fh)
            w.writerow(["piesa_id", "piesa", "volum_cm3", "suprafata_cm2", "strat_mm",
                        "pereti", "umplere_procent", "timp_estimat_studio_min",
                        "timp_real_printer_min", "filament_g", "observatii"])
            for f in facts:
                w.writerow([f["id"], f["file"], f["volume_cm3"], f["area_cm2"],
                            "", "", "", "", "", "", ""])
        print(f"recording sheet written: {sheet}")
    else:
        print(f"recording sheet kept as is: {sheet}")

    print(f"\n{len(facts)} STL + geometry.json written to {OUT}")


if __name__ == "__main__":
    main()
