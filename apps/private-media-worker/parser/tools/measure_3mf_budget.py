"""Measure the 3MF XML element budget on the real parser path (item 2569).

Why this exists: the 2,000,000-element cap in ``limits.py`` was a planner number
(D-40), and the plan asked for it to be re-derived by measurement before the
parser shipped. ``lxml`` memory follows the element count, but how much one
element costs depends on its attributes — a mesh vertex carries three
coordinate strings, a bare ``<v/>`` carries none — so the only honest way to
set the cap is to run the real loader against generated packages and read the
peak RSS.

What it measures: a 3MF package whose model part is either

* ``grid`` — a (k+1)² vertex grid with 2k² manifold triangles (1.5 elements per
  triangle, the shape a real exported mesh has), or
* ``soup`` — independent triangles, 4 elements per triangle (the worst ratio a
  legal mesh can have).

Each size runs in its own subprocess so ``ru_maxrss`` is that parse's peak, not
the harness's. Run it from the parser directory with the pinned venv:

    .venv/bin/python tools/measure_3mf_budget.py

It is deliberately not part of pytest: a full run is ~20 s and allocates up to
1.8 GB. Re-run it when ``trimesh``, ``lxml``, ``limits.XML_MAX_ELEMENTS`` or the
sandbox memory limit changes, and update ``limits.py``/``PROTOCOL.md`` with the
new table.
"""

from __future__ import annotations

import io
import json
import os
import resource
import subprocess
import sys
import time
import zipfile

PYTHON = sys.executable
SRC = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "src")

#: PLAN §9.7 item 2568 sizes the sandbox at 1.5 GiB. The cap must leave room for
#: the process itself, the part bytes preflight holds, and longer attributes
#: than the generator writes, so the budget is set against 80% of it.
SANDBOX_MIB = 1536
BUDGET_FRACTION = 0.80

_CONTENT_TYPES = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>'
    "</Types>"
)
_RELS = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    '<Relationship Target="/3d/3dmodel.model" Id="rel0" '
    'Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>'
    "</Relationships>"
)


def model_xml(kind: str, triangles: int) -> tuple[bytes, int, int]:
    """Return (model part, triangles emitted, element count) for one shape."""
    if kind == "grid":
        k = max(1, int((triangles // 2) ** 0.5))
        vertices = (k + 1) ** 2
        tris = 2 * k * k
        parts = [
            '<?xml version="1.0" encoding="UTF-8"?>\n'
            '<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n'
            "<resources>\n<object id=\"1\" type=\"model\">\n<mesh>\n<vertices>\n"
        ]
        parts.extend(
            f'<vertex x="{i * 2.5:.4f}" y="{j * 2.5:.4f}" z="0.0000"/>\n'
            for i in range(k + 1)
            for j in range(k + 1)
        )
        parts.append("</vertices>\n<triangles>\n")
        width = k + 1
        for i in range(k):
            for j in range(k):
                a = i * width + j
                parts.append(f'<triangle v1="{a}" v2="{a + 1}" v3="{a + width}"/>\n')
                parts.append(f'<triangle v1="{a + 1}" v2="{a + width + 1}" v3="{a + width}"/>\n')
    else:
        tris = triangles
        vertices = 3 * triangles
        parts = [
            '<?xml version="1.0" encoding="UTF-8"?>\n'
            '<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n'
            "<resources>\n<object id=\"1\" type=\"model\">\n<mesh>\n<vertices>\n"
        ]
        parts.extend(
            f'<vertex x="{i * 0.125:.4f}" y="{i * 0.0625:.4f}" z="0.0000"/>\n'
            for i in range(vertices)
        )
        parts.append("</vertices>\n<triangles>\n")
        parts.extend(
            f'<triangle v1="{3 * i}" v2="{3 * i + 1}" v3="{3 * i + 2}"/>\n'
            for i in range(tris)
        )
    parts.append("</triangles>\n</mesh>\n</object>\n</resources>\n<build><item objectid=\"1\"/></build>\n</model>\n")
    # model + resources + object + mesh + vertices + triangles + build + item
    return "".join(parts).encode(), tris, vertices + tris + 8


def package(kind: str, triangles: int) -> tuple[bytes, int, int, int]:
    model, tris, elements = model_xml(kind, triangles)
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
        archive.writestr("[Content_Types].xml", _CONTENT_TYPES)
        archive.writestr("_rels/.rels", _RELS)
        archive.writestr("3d/3dmodel.model", model)
    return buffer.getvalue(), tris, elements, len(model)


def run(kind: str, triangles: int) -> dict:
    started = time.monotonic()
    completed = subprocess.run(
        [PYTHON, __file__, "--worker", kind, str(triangles)],
        capture_output=True,
        text=True,
        env=dict(os.environ, PYTHONPATH=SRC),
        timeout=900,
    )
    if completed.returncode != 0:
        return {"kind": kind, "triangles": triangles, "error": completed.stderr[-1500:]}
    payload = json.loads(completed.stdout.strip().splitlines()[-1])
    payload["seconds"] = round(time.monotonic() - started, 3)
    return payload


def worker(kind: str, triangles: int) -> None:
    from forma_mesh_parser.parse_mesh import analyse
    from forma_mesh_parser.preflight import Deadline, MeshSource, Rejection

    data, tris, elements, xml_bytes = package(kind, triangles)
    deadline = Deadline(600.0)
    record = {
        "kind": kind,
        "triangles": tris,
        "elements": elements,
        "xml_mib": round(xml_bytes / (1024 * 1024), 2),
        "zip_mib": round(len(data) / (1024 * 1024), 2),
    }
    try:
        # The parse half only: preflight's streaming cost is measured separately
        # and is ~10 MiB of part bytes, not the tree.
        geometry = analyse(data, MeshSource("3mf", "3mf", "mm", 1.0), deadline)
        record["result"] = "ok"
        record["reported_triangles"] = geometry.triangle_count
    except Rejection as exc:
        record["result"] = exc.code
    record["peak_rss_mib"] = round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024, 1)
    print(json.dumps(record))
    sys.exit(0)


def fit(rows: list[dict]) -> tuple[float, float]:
    """Least squares for peak_MiB = base + k * elements/1000 on the grid rows."""
    points = [(row["elements"] / 1000, row["peak_rss_mib"]) for row in rows if row["kind"] == "grid"]
    n = len(points)
    mean_x = sum(x for x, _ in points) / n
    mean_y = sum(y for _, y in points) / n
    slope = sum((x - mean_x) * (y - mean_y) for x, y in points) / sum((x - mean_x) ** 2 for x, _ in points)
    return slope, mean_y - slope * mean_x


def main() -> None:
    rows = []
    for triangles in (50_000, 100_000, 200_000, 300_000, 400_000, 500_000, 750_000):
        row = run("grid", triangles)
        rows.append(row)
        print(json.dumps(row), flush=True)
    for triangles in (50_000, 100_000):
        row = run("soup", triangles)
        rows.append(row)
        print(json.dumps(row), flush=True)

    grid = [row for row in rows if row.get("result") == "ok" and row["kind"] == "grid"]
    slope, base = fit(grid)
    affordable = (SANDBOX_MIB * BUDGET_FRACTION - base) / slope * 1000
    print()
    print(f"fit: peak MiB = {base:.0f} + {slope:.2f} x (elements / 1000)")
    print(f"elements per triangle: grid {grid[0]['elements'] / grid[0]['triangles']:.2f}, "
          f"soup {rows[-1]['elements'] / rows[-1]['triangles']:.2f}")
    print(f"elements affordable at {BUDGET_FRACTION:.0%} of {SANDBOX_MIB} MiB: {affordable:,.0f}")
    print(f"at the measured ceiling of 100% ({SANDBOX_MIB} MiB): "
          f"{(SANDBOX_MIB - base) / slope * 1000:,.0f} elements")


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--worker":
        worker(sys.argv[2], int(sys.argv[3]))
    main()
