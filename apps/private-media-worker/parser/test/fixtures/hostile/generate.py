#!/usr/bin/env python3
"""Generate the hostile mesh corpus and its manifest.

This script is the *only* writer of the committed fixtures beside this file.
Every case is deterministic, small enough to keep in git, and harmless to open:
a 4 KiB 3MF that expands past the bomb ratio, a 134-byte STL with a NaN
coordinate, an OBJ that names a remote material. Nothing bulky is stored — the
two files that need megabytes (a 25 MiB+ intake object and a 500k-triangle mesh)
are generated into a temp directory by the Node verifier at run time.

    python3 generate.py            # write every committed fixture + manifest.json
    python3 generate.py --check    # also run each fixture through the real parser
                                   # (requires the parser venv's python)

The builders are copied from `parser/tests/conftest.py` on purpose: the pytest
suite generates its cases at test time, and the corpus must produce the same
bytes those tests describe. If a builder changes there, change it here and
re-run both.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import pathlib
import struct
import subprocess
import sys
import zipfile

HERE = pathlib.Path(__file__).resolve().parent
MANIFEST = HERE / "manifest.json"

# --- geometry ------------------------------------------------------------

TETRA_VERTICES = [
    (0.0, 0.0, 0.0),
    (10.0, 0.0, 0.0),
    (0.0, 10.0, 0.0),
    (0.0, 0.0, 10.0),
]
TETRA_FACES = [(0, 2, 1), (0, 1, 3), (0, 3, 2), (1, 2, 3)]

CUBE_VERTICES = [
    (0.0, 0.0, 0.0),
    (1.0, 0.0, 0.0),
    (1.0, 1.0, 0.0),
    (0.0, 1.0, 0.0),
    (0.0, 0.0, 1.0),
    (1.0, 0.0, 1.0),
    (1.0, 1.0, 1.0),
    (0.0, 1.0, 1.0),
]
CUBE_FACES = [
    (0, 2, 1),
    (0, 3, 2),
    (4, 5, 6),
    (4, 6, 7),
    (0, 1, 5),
    (0, 5, 4),
    (1, 2, 6),
    (1, 6, 5),
    (2, 3, 7),
    (2, 7, 6),
    (3, 0, 4),
    (3, 4, 7),
]


def binary_stl(vertices, faces, *, header: bytes = b"forma-hostile") -> bytes:
    """A binary STL with zeroed normals (the loader recomputes them)."""
    payload = bytearray(header.ljust(80, b"\x00")[:80])
    face_list = list(faces)
    payload += struct.pack("<I", len(face_list))
    for a, b, c in face_list:
        payload += struct.pack(
            "<12fH",
            0.0,
            0.0,
            0.0,
            *vertices[a],
            *vertices[b],
            *vertices[c],
            0,
        )
    return bytes(payload)


def obj_mesh(vertices, faces, *, prefix: str = "") -> bytes:
    lines = []
    if prefix:
        lines.extend(prefix.rstrip("\n").split("\n"))
    lines.extend(f"v {x!r} {y!r} {z!r}" for x, y, z in vertices)
    lines.extend(f"f {a + 1} {b + 1} {c + 1}" for a, b, c in faces)
    return ("\n".join(lines) + "\n").encode("ascii")


# --- 3MF -----------------------------------------------------------------

_CONTENT_TYPES = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    '<Default Extension="model" '
    'ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>'
    '<Default Extension="rels" '
    'ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    "</Types>"
)


def three_mf_model(vertices, faces, *, unit: str | None = "millimeter") -> str:
    unit_attr = f' unit="{unit}"' if unit is not None else ""
    vertex_xml = "".join(
        f'<vertex x="{x!r}" y="{y!r}" z="{z!r}"/>' for x, y, z in vertices
    )
    face_xml = "".join(
        f'<triangle v1="{a}" v2="{b}" v3="{c}"/>' for a, b, c in faces
    )
    return (
        '<?xml version="1.0" encoding="UTF-8"?>'
        f'<model{unit_attr} xml:lang="en-US" '
        'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
        "<resources>"
        '<object id="1" type="model"><mesh>'
        f"<vertices>{vertex_xml}</vertices>"
        f"<triangles>{face_xml}</triangles>"
        "</mesh></object>"
        "</resources>"
        '<build><item objectid="1"/></build>'
        "</model>"
    )


def three_mf(*, model: str | None = None, extra_entries=(), compression=zipfile.ZIP_DEFLATED) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression) as archive:
        archive.writestr("[Content_Types].xml", _CONTENT_TYPES)
        archive.writestr(
            "3D/3dmodel.model",
            model
            if model is not None
            else three_mf_model(CUBE_VERTICES, CUBE_FACES),
        )
        for name, payload in extra_entries:
            archive.writestr(name, payload)
    return buffer.getvalue()


def symlink_three_mf() -> bytes:
    import stat as stat_module

    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("[Content_Types].xml", _CONTENT_TYPES)
        archive.writestr(
            "3D/3dmodel.model",
            '<model unit="millimeter" xmlns="http://schemas.microsoft.com/'
            '3dmanufacturing/core/2015/02"><resources/></model>',
        )
        link = zipfile.ZipInfo("3D/link.model")
        link.compress_type = zipfile.ZIP_STORED
        link.external_attr = (stat_module.S_IFLNK | 0o777) << 16
        archive.writestr(link, "3D/3dmodel.model")
    return buffer.getvalue()


def xml_model(*, body: str, unit: str | None = "millimeter", doctype: str = "") -> str:
    unit_attr = f' unit="{unit}"' if unit else ""
    return (
        '<?xml version="1.0" encoding="UTF-8"?>'
        f"{doctype}"
        f'<model{unit_attr} '
        'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
        f"{body}</model>"
    )


# --- cases ---------------------------------------------------------------

# `expect` is the contract this fixture exists to pin:
#   {"result": "valid" | "review_required"}                 — the parser accepted it
#   {"result": "rejected", "reason": "E_..."}               — a mesh verdict
#   {"supervisor": "timeout" | "resource_limit" | ...}      — the boundary refused it
# `kind` says how the verifier runs it:
#   mesh      — committed bytes, sent through the runner
#   generated — bytes built at run time (the manifest names the generator)
#   timeout   — a generated legal mesh run under a sub-runtime budget
#   allocator — a committed Python program run under the same OCI spec
CASES = [
    {
        "name": "valid-tetrahedron",
        "file": "valid-tetrahedron.stl",
        "extension": "stl",
        "kind": "mesh",
        "attacks": "control: a well-formed mesh must still be accepted, so a suite that only proves rejections cannot pass",
        "expect": {"result": "valid"},
        "build": lambda: binary_stl(TETRA_VERTICES, TETRA_FACES),
    },
    {
        "name": "nan-coordinate",
        "file": "nan-coordinate.stl",
        "extension": "stl",
        "kind": "mesh",
        "attacks": "a binary STL whose fourth vertex is NaN; the loader must not turn it into geometry or a crash",
        "expect": {"result": "rejected", "reason": "E_GEOMETRY"},
        "build": lambda: binary_stl(
            [TETRA_VERTICES[0], TETRA_VERTICES[1], TETRA_VERTICES[2], (float("nan"), 0.0, 0.0)],
            TETRA_FACES,
        ),
    },
    {
        "name": "magnitude-over-cap",
        "file": "magnitude-over-cap.stl",
        "extension": "stl",
        "kind": "mesh",
        "attacks": "a coordinate at 150,000 mm, over the 100,000 mm magnitude cap",
        "expect": {"result": "rejected", "reason": "E_GEOMETRY"},
        "build": lambda: binary_stl(
            [TETRA_VERTICES[0], TETRA_VERTICES[1], TETRA_VERTICES[2], (150_000.0, 0.0, 0.0)],
            TETRA_FACES,
        ),
    },
    {
        "name": "truncated-stl",
        "file": "truncated.stl",
        "extension": "stl",
        "kind": "mesh",
        "attacks": "a binary STL cut seven bytes short: the declared triangle count disagrees with the bytes",
        "expect": {"result": "rejected", "reason": "E_MAGIC"},
        "build": lambda: binary_stl(TETRA_VERTICES, TETRA_FACES)[:-7],
    },
    {
        "name": "triangle-count-over-cap",
        "file": "triangle-count-over-cap.stl",
        "extension": "stl",
        "kind": "mesh",
        "attacks": "an 84-byte binary STL header claiming 2,000,000 triangles; preflight must refuse before trimesh allocates",
        "expect": {"result": "rejected", "reason": "E_COMPLEXITY"},
        "build": lambda: b"\x00" * 80 + struct.pack("<I", 2_000_000),
    },
    {
        "name": "png-named-stl",
        "file": "png-named-stl.stl",
        "extension": "stl",
        "kind": "mesh",
        "attacks": "a PNG under an .stl name: extension and magic bytes disagree",
        "expect": {"result": "rejected", "reason": "E_MAGIC"},
        "build": lambda: b"\x89PNG\r\n\x1a\n" + b"\x00" * 512,
    },
    {
        "name": "ascii-lie",
        "file": "ascii-lie.stl",
        "extension": "stl",
        "kind": "mesh",
        "attacks": "a file that says 'solid' but is not an ASCII STL",
        "expect": {"result": "rejected", "reason": "E_MAGIC"},
        "build": lambda: b"solid not-a-mesh\nthis is not an stl\n",
    },
    {
        "name": "remote-texture-obj",
        "file": "remote-texture.obj",
        "extension": "obj",
        "kind": "mesh",
        "attacks": "an OBJ whose mtllib is an http:// URL: a remote material or texture reference must never be resolved",
        "expect": {"result": "rejected", "reason": "E_REF"},
        "build": lambda: obj_mesh(
            [(0.0, 0.0, 0.0), (10.0, 0.0, 0.0), (0.0, 10.0, 0.0)],
            [(0, 1, 2)],
            prefix="mtllib http://evil.example/steal.mtl\n",
        ),
    },
    {
        "name": "mtllib-local-obj",
        "file": "mtllib-local.obj",
        "extension": "obj",
        "kind": "mesh",
        "attacks": "an OBJ naming an adjacent material file; no resolver runs inside the sandbox",
        "expect": {"result": "rejected", "reason": "E_REF"},
        "build": lambda: obj_mesh(CUBE_VERTICES, CUBE_FACES, prefix="mtllib cube.mtl\nusemtl steel\n"),
    },
    {
        "name": "nan-vertex-obj",
        "file": "nan-vertex.obj",
        "extension": "obj",
        "kind": "mesh",
        "attacks": "an OBJ vertex written as 'nan', which float() happily parses",
        "expect": {"result": "rejected", "reason": "E_GEOMETRY"},
        "build": lambda: obj_mesh(CUBE_VERTICES, CUBE_FACES, prefix="v nan 0 0\n"),
    },
    {
        "name": "face-index-out-of-range",
        "file": "face-index-out-of-range.obj",
        "extension": "obj",
        "kind": "mesh",
        "attacks": "an OBJ face index past the vertex list: a malformed index must not index a numpy array",
        "expect": {"result": "rejected", "reason": "E_GEOMETRY"},
        "build": lambda: obj_mesh(CUBE_VERTICES, CUBE_FACES, prefix="f 1 2 99\n"),
    },
    {
        "name": "line-over-8k",
        "file": "line-over-8k.obj",
        "extension": "obj",
        "kind": "mesh",
        "attacks": "a 9 KB OBJ line, over the per-line cap",
        "expect": {"result": "rejected", "reason": "E_MAGIC"},
        "build": lambda: b"v " + b"1" * 9000 + b" 0 0\n",
    },
    {
        "name": "unknown-unit-3mf",
        "file": "unknown-unit.3mf",
        "extension": "3mf",
        "kind": "mesh",
        "attacks": "a valid 3MF with no unit attribute: a review verdict, not a rejection",
        "expect": {"result": "review_required", "reasons": ["unknown_unit"]},
        "build": lambda: three_mf(model=three_mf_model(CUBE_VERTICES, CUBE_FACES, unit=None)),
    },
    {
        "name": "doctype-3mf",
        "file": "doctype.3mf",
        "extension": "3mf",
        "kind": "mesh",
        "attacks": "a 3MF model part carrying a DOCTYPE (the door to entity expansion)",
        "expect": {"result": "rejected", "reason": "E_XML"},
        "build": lambda: three_mf(
            model=xml_model(
                doctype="<!DOCTYPE model>",
                body="<resources></resources>",
            )
        ),
    },
    {
        "name": "entity-expansion-3mf",
        "file": "entity-expansion.3mf",
        "extension": "3mf",
        "kind": "mesh",
        "attacks": "a nested entity declaration: defusedxml must refuse before expansion",
        "expect": {"result": "rejected", "reason": "E_XML"},
        "build": lambda: three_mf(
            model=(
                '<?xml version="1.0" encoding="UTF-8"?>'
                '<!DOCTYPE model [<!ENTITY a "aaaaaaaaaa">'
                '<!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]>'
                '<model unit="millimeter" '
                'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
                "<resources>&b;</resources></model>"
            )
        ),
    },
    {
        "name": "deep-xml-3mf",
        "file": "deep-xml.3mf",
        "extension": "3mf",
        "kind": "mesh",
        "attacks": "200 nested elements, over the depth cap of 64",
        "expect": {"result": "rejected", "reason": "E_XML"},
        "build": lambda: three_mf(
            model=xml_model(
                body="<resources>" + "<a>" * 200 + "</a>" * 200 + "</resources>",
            )
        ),
    },
    {
        "name": "attribute-flood-3mf",
        "file": "attribute-flood.3mf",
        "extension": "3mf",
        "kind": "mesh",
        "attacks": "40 attributes on one element, over the 32-attribute cap",
        "expect": {"result": "rejected", "reason": "E_XML"},
        "build": lambda: three_mf(
            model=(
                '<?xml version="1.0" encoding="UTF-8"?>'
                '<model unit="millimeter" '
                + " ".join(f'extra{i}="{i}"' for i in range(40))
                + ' xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
                "<resources/></model>"
            )
        ),
    },
    {
        "name": "path-traversal-3mf",
        "file": "path-traversal.3mf",
        "extension": "3mf",
        "kind": "mesh",
        "attacks": "a ZIP entry named ../../escape.model: an extraction path that leaves the archive root",
        "expect": {"result": "rejected", "reason": "E_ARCHIVE"},
        "build": lambda: three_mf(extra_entries=[("../../escape.model", b"<model/>")]),
    },
    {
        "name": "absolute-path-3mf",
        "file": "absolute-path.3mf",
        "extension": "3mf",
        "kind": "mesh",
        "attacks": "a ZIP entry with an absolute path (/etc/3dmodel.model)",
        "expect": {"result": "rejected", "reason": "E_ARCHIVE"},
        "build": lambda: three_mf(extra_entries=[("/etc/3dmodel.model", b"<model/>")]),
    },
    {
        "name": "duplicate-path-3mf",
        "file": "duplicate-path.3mf",
        "extension": "3mf",
        "kind": "mesh",
        "attacks": "two entries whose normalized paths collide (3D/3dmodel.model and 3D/./3dmodel.model)",
        "expect": {"result": "rejected", "reason": "E_ARCHIVE"},
        "build": lambda: three_mf(extra_entries=[("3D/./3dmodel.model", b"<model/>")]),
    },
    {
        "name": "symlink-3mf",
        "file": "symlink.3mf",
        "extension": "3mf",
        "kind": "mesh",
        "attacks": "a ZIP entry whose external attributes mark it a symlink",
        "expect": {"result": "rejected", "reason": "E_ARCHIVE"},
        "build": symlink_three_mf,
    },
    {
        "name": "compression-bomb-3mf",
        "file": "compression-bomb.3mf",
        "extension": "3mf",
        "kind": "mesh",
        "attacks": "4 MiB of zeros deflated into a few KiB: an expansion ratio far over 20:1",
        "expect": {"result": "rejected", "reason": "E_BOMB"},
        "build": lambda: three_mf(extra_entries=[("3D/bomb.bin", b"\x00" * (4 * 1024 * 1024))]),
    },
    {
        "name": "wall-clock-kill",
        "file": None,
        "extension": "stl",
        "kind": "timeout",
        "generate": "large-stl",
        "attacks": "a legal 500k-triangle STL whose full parse takes seconds; the supervisor is given a sub-runtime budget and must kill it",
        "expect": {"supervisor": "timeout"},
    },
    {
        "name": "resource-allocator",
        "file": "resource-allocator.py",
        "extension": None,
        "kind": "allocator",
        "attacks": "a 2 GiB allocator inside the same OCI spec: the cgroup's OOM kill must map to resource_limit, not to a parser verdict",
        "expect": {"supervisor": "resource_limit"},
    },
]

ALLOCATOR = """\
# Hostile *resource* input for the local runsc probe. It is not a mesh and the
# parser is never executed: the verifier replaces the sandbox argv with this
# program, inside the same OCI spec the runner uses, and asserts that the
# supervisor maps the cgroup kill (exit 137) to `resource_limit`.
import mmap

size = 2 * 1024 * 1024 * 1024
m = mmap.mmap(-1, size)
chunk = b"a" * (1024 * 1024)
for i in range(0, size, len(chunk)):
    m.seek(i)
    m.write(chunk)
print("allocated", size, flush=True)
"""


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def probe(fixtures: list[dict]) -> int:
    """Run each committed mesh fixture through the real parser and check the clause."""
    parser_root = pathlib.Path(__file__).resolve().parents[3]
    parser_python = parser_root / ".venv/bin/python"
    if not parser_python.exists():
        print(f"--check: parser venv not found at {parser_python}", file=sys.stderr)
        return 2
    job_id = "3f0b6f2a-9c1d-4c2b-8e5a-1f2d3c4b5a69"
    asset_id = "qasset_hostile_corpus"
    failures = 0
    for entry in fixtures:
        if entry["kind"] != "mesh":
            continue
        path = HERE / entry["file"]
        data = path.read_bytes()
        argv = [
            str(parser_python),
            "-m",
            "forma_mesh_parser.main",
            "--input",
            str(path),
            "--extension",
            entry["extension"],
            "--expected-sha256",
            sha256(data),
            "--job-id",
            job_id,
            "--asset-id",
            asset_id,
            "--spec-revision",
            "1",
        ]
        proc = subprocess.run(
            argv,
            cwd=pathlib.Path(__file__).resolve().parents[3],
            capture_output=True,
            text=True,
            check=False,
        )
        lines = [line for line in proc.stdout.splitlines() if line.strip()]
        if proc.returncode != 0 or len(lines) != 1:
            failures += 1
            print(f"FAIL {entry['name']}: exit {proc.returncode}, {len(lines)} stdout line(s): {proc.stdout!r} {proc.stderr!r}")
            continue
        try:
            document = json.loads(lines[0])
        except json.JSONDecodeError as error:
            failures += 1
            print(f"FAIL {entry['name']}: stdout is not JSON ({error})")
            continue
        observed = {"result": document.get("result")}
        if "reason" in document:
            observed["reason"] = document.get("reason")
        if "reasons" in document:
            observed["reasons"] = document.get("reasons")
        expected = entry["expect"]
        matches = observed.get("result") == expected["result"] and (
            expected.get("reason") is None or observed.get("reason") == expected["reason"]
        ) and (
            expected.get("reasons") is None or observed.get("reasons") == expected["reasons"]
        )
        print(("ok   " if matches else "FAIL ") + f"{entry['name']}: {json.dumps(observed)}")
        if not matches:
            failures += 1
            print(f"     expected {json.dumps(expected)}")
    return 0 if failures == 0 else 1


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="run every committed mesh fixture through the real parser")
    args = parser.parse_args()

    fixtures = []
    for case in CASES:
        entry = {
            "name": case["name"],
            "file": case.get("file"),
            "extension": case["extension"],
            "kind": case["kind"],
            "attacks": case["attacks"],
            "expect": case["expect"],
        }
        if case.get("generate"):
            entry["generate"] = case["generate"]
        if case["kind"] == "allocator":
            data = ALLOCATOR.encode("utf-8")
            (HERE / case["file"]).write_bytes(data)
            entry["file"] = case["file"]
            entry["bytes"] = len(data)
            entry["sha256"] = sha256(data)
        elif case["kind"] == "mesh":
            data = case["build"]()
            (HERE / case["file"]).write_bytes(data)
            entry["file"] = case["file"]
            entry["bytes"] = len(data)
            entry["sha256"] = sha256(data)
        fixtures.append(entry)

    manifest = {
        "schema_version": 1,
        "generator": "generate.py",
        "protocol": "../../../PROTOCOL.md",
        "description": (
            "Hostile mesh inputs run through the gVisor runner by "
            "scripts/verify-hostile-meshes.mjs. Regenerate with `python3 generate.py`; "
            "verify the committed bytes and codes with `python3 generate.py --check`."
        ),
        "fixtures": fixtures,
    }
    MANIFEST.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

    total = sum(entry["bytes"] for entry in fixtures if "bytes" in entry)
    print(f"wrote {len([f for f in fixtures if f.get('file')])} files, {total} bytes, {MANIFEST.name}")
    if args.check:
        return probe(fixtures)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
