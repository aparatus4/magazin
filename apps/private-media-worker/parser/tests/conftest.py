"""Fixture builders and a small CLI harness.

Every fixture is generated in a tmp dir at test time: the repository carries no
binary blobs, and each hostile case is visible in the test that needs it.
"""

from __future__ import annotations

import hashlib
import io
import json
import pathlib
import struct
import zipfile
from typing import Iterable, Sequence

import pytest

from forma_mesh_parser import main as cli

JOB_ID = "3f0b6f2a-9c1d-4c2b-8e5a-1f2d3c4b5a69"
ASSET_ID = "asset-test-0001"
SPEC_REVISION = 7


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


def binary_stl(
    vertices: Sequence[tuple[float, float, float]],
    faces: Iterable[tuple[int, int, int]],
    *,
    header: bytes = b"forma-test",
) -> bytes:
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


def ascii_stl(
    vertices: Sequence[tuple[float, float, float]],
    faces: Iterable[tuple[int, int, int]],
    *,
    name: str = "forma",
) -> bytes:
    lines = [f"solid {name}"]
    for a, b, c in faces:
        lines.append("  facet normal 0 0 0")
        lines.append("    outer loop")
        for index in (a, b, c):
            x, y, z = vertices[index]
            lines.append(f"      vertex {x!r} {y!r} {z!r}")
        lines.append("    endloop")
        lines.append("  endfacet")
    lines.append(f"endsolid {name}")
    return ("\n".join(lines) + "\n").encode("ascii")


def obj_mesh(
    vertices: Sequence[tuple[float, float, float]],
    faces: Iterable[tuple[int, int, int]],
    *,
    prefix: str = "",
) -> bytes:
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


def three_mf_model(
    vertices: Sequence[tuple[float, float, float]],
    faces: Iterable[tuple[int, int, int]],
    *,
    unit: str | None = "millimeter",
) -> str:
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


def three_mf(
    *,
    model: str | None = None,
    extra_entries: Sequence[tuple[str, bytes]] = (),
) -> bytes:
    """A 3MF package: content types + ``3D/3dmodel.model`` + extra entries."""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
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


# --- harness -------------------------------------------------------------


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def cli_argv(
    path: str,
    extension: str,
    *,
    expected_sha256: str | None = None,
    job_id: str = JOB_ID,
    asset_id: str = ASSET_ID,
    spec_revision: int = SPEC_REVISION,
) -> list[str]:
    return [
        "--input",
        path,
        "--extension",
        extension,
        "--expected-sha256",
        expected_sha256
        if expected_sha256 is not None
        else sha256_hex(pathlib.Path(path).read_bytes()),
        "--job-id",
        job_id,
        "--asset-id",
        asset_id,
        "--spec-revision",
        str(spec_revision),
    ]


class Outcome:
    def __init__(self, code: int, stdout: str, stderr: str) -> None:
        self.code = code
        self.stdout = stdout
        self.stderr = stderr

    @property
    def document(self) -> dict:
        lines = self.stdout.splitlines()
        assert len(lines) == 1, f"expected exactly one stdout line, got {lines!r}"
        return json.loads(lines[0])


@pytest.fixture
def run_cli(tmp_path, capsys):
    """Run the parser in-process on ``data`` and return its exit code + stdout."""

    def _run(
        data: bytes,
        extension: str,
        *,
        expected_sha256: str | None = None,
        filename: str = "input.bin",
        **kwargs,
    ) -> Outcome:
        path = tmp_path / filename
        path.write_bytes(data)
        argv = cli_argv(
            str(path),
            extension,
            expected_sha256=expected_sha256,
            **kwargs,
        )
        code = cli.main(argv)
        captured = capsys.readouterr()
        return Outcome(code, captured.out, captured.err)

    return _run


ANALYSIS_KEYS = {
    "schema_version",
    "job_id",
    "asset_id",
    "spec_revision",
    "input_sha256",
    "parser_version",
    "result",
    "unit",
    "bounds_mm",
    "volume_mm3",
    "vertex_count",
    "triangle_count",
    "component_count",
    "watertight",
    "manifold",
    "reasons",
}

REJECTION_KEYS = {
    "schema_version",
    "job_id",
    "asset_id",
    "spec_revision",
    "input_sha256",
    "parser_version",
    "result",
    "reason",
}


def assert_analysis_shape(document: dict) -> None:
    assert set(document) == ANALYSIS_KEYS, document
    assert set(document["bounds_mm"]) == {"x", "y", "z"}
    assert document["schema_version"] == 1
    assert document["parser_version"] == "1.0.0"
    assert document["job_id"] == JOB_ID
    assert document["asset_id"] == ASSET_ID
    assert document["spec_revision"] == SPEC_REVISION


def assert_rejection_shape(document: dict, code: str) -> None:
    assert set(document) == REJECTION_KEYS, document
    assert document["result"] == "rejected"
    assert document["reason"] == code
    assert document["schema_version"] == 1
    assert document["parser_version"] == "1.0.0"
