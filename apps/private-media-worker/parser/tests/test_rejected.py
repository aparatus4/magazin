"""Hostile inputs: each one is a result document, never an exception."""

from __future__ import annotations

import hashlib
import io
import struct
import zipfile

import pytest

from conftest import (
    ANALYSIS_KEYS,
    CUBE_FACES,
    CUBE_VERTICES,
    REJECTION_KEYS,
    TETRA_FACES,
    TETRA_VERTICES,
    assert_rejection_shape,
    binary_stl,
    obj_mesh,
    three_mf,
)

import forma_mesh_parser.limits as limits
import forma_mesh_parser.parse_mesh as parse_mesh
import forma_mesh_parser.preflight as preflight
from forma_mesh_parser.preflight import Deadline


def test_truncated_binary_stl_is_magic(run_cli):
    truncated = binary_stl(TETRA_VERTICES, TETRA_FACES)[:-7]
    outcome = run_cli(truncated, "stl")

    assert outcome.code == 0
    assert_rejection_shape(outcome.document, "E_MAGIC")


def test_binary_header_triangle_count_over_cap_is_complexity(run_cli, monkeypatch):
    # 80-byte header + a count of 2,000,000 triangles: nothing else follows.
    payload = b"\x00" * 80 + struct.pack("<I", 2_000_000)
    assert len(payload) == 84

    def _must_not_load(*args, **kwargs):  # pragma: no cover - fails the test
        raise AssertionError("trimesh must not be reached for an over-cap header")

    monkeypatch.setattr(parse_mesh.trimesh, "load", _must_not_load)

    outcome = run_cli(payload, "stl")
    assert outcome.code == 0
    assert_rejection_shape(outcome.document, "E_COMPLEXITY")


def test_preflight_rejects_over_cap_header_before_any_parse():
    with pytest.raises(preflight.Rejection) as excinfo:
        preflight.inspect(
            b"\x00" * 80 + struct.pack("<I", 2_000_000), "stl", Deadline()
        )
    assert excinfo.value.code == "E_COMPLEXITY"


def test_non_mesh_bytes_are_magic(run_cli):
    outcome = run_cli(b"\x89PNG\r\n\x1a\n" + b"\x00" * 512, "stl")

    assert outcome.code == 0
    assert_rejection_shape(outcome.document, "E_MAGIC")


def test_input_over_25_mib_is_size(run_cli):
    payload = b"\x00" * (25 * 1024 * 1024 + 1)
    outcome = run_cli(payload, "stl")

    assert outcome.code == 0
    assert_rejection_shape(outcome.document, "E_SIZE")
    assert outcome.document["input_sha256"] == hashlib.sha256(payload).hexdigest()


def test_binary_stl_with_nan_coordinate_is_geometry(run_cli):
    vertices = [TETRA_VERTICES[0], TETRA_VERTICES[1], TETRA_VERTICES[2], (float("nan"), 0.0, 0.0)]
    outcome = run_cli(binary_stl(vertices, TETRA_FACES), "stl")

    assert outcome.code == 0
    assert_rejection_shape(outcome.document, "E_GEOMETRY")


def test_obj_line_over_8_kib_is_magic(run_cli):
    outcome = run_cli(b"v " + b"1" * 9000 + b" 0 0\n", "obj")

    assert outcome.code == 0
    assert_rejection_shape(outcome.document, "E_MAGIC")


def test_3mf_over_256_entries_is_archive(run_cli):
    payload = three_mf(
        extra_entries=[(f"3D/pad-{index}.bin", b"x") for index in range(260)]
    )
    outcome = run_cli(payload, "3mf")

    assert outcome.code == 0
    assert_rejection_shape(outcome.document, "E_ARCHIVE")


def test_3mf_with_doctype_but_no_entity_is_xml(run_cli):
    model = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        "<!DOCTYPE model>"
        '<model unit="millimeter" '
        'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
        "<resources/></model>"
    )
    outcome = run_cli(three_mf(model=model), "3mf")

    assert outcome.code == 0
    assert_rejection_shape(outcome.document, "E_XML")


def test_3mf_with_deeply_nested_xml_is_xml(run_cli):
    depth = 200
    nested = "<a>" * depth + "</a>" * depth
    model = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<model unit="millimeter" '
        'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
        f"<resources>{nested}</resources></model>"
    )
    outcome = run_cli(three_mf(model=model), "3mf")

    assert outcome.code == 0
    assert_rejection_shape(outcome.document, "E_XML")


def test_3mf_with_too_many_attributes_is_xml(run_cli):
    attributes = " ".join(f'extra{i}="{i}"' for i in range(40))
    model = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        f'<model unit="millimeter" {attributes} '
        'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
        "<resources/></model>"
    )
    outcome = run_cli(three_mf(model=model), "3mf")

    assert outcome.code == 0
    assert_rejection_shape(outcome.document, "E_XML")


def test_3mf_over_the_element_budget_is_xml(run_cli, monkeypatch):
    # The budget is a module constant, so lowering it here proves the walk
    # enforces it without generating a 27 MB fixture. The measured value and
    # its derivation live in limits.py/PROTOCOL.md (item 2569).
    monkeypatch.setattr(limits, "XML_MAX_ELEMENTS", 64)
    model = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<model unit="millimeter" '
        'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
        f'<resources><object id="1">{"<v/>" * 80}</object></resources>'
        '<build><item objectid="1"/></build></model>'
    )
    outcome = run_cli(three_mf(model=model), "3mf")

    assert outcome.code == 0
    assert_rejection_shape(outcome.document, "E_XML")


def test_3mf_xml_part_over_the_part_cap_is_xml(run_cli, monkeypatch):
    monkeypatch.setattr(limits, "XML_PART_MAX_BYTES", 512)
    model = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<model unit="millimeter" '
        'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
        f'<resources><object id="1" name="{"x" * 1024}"/></resources></model>'
    )
    outcome = run_cli(three_mf(model=model), "3mf")

    assert outcome.code == 0
    assert_rejection_shape(outcome.document, "E_XML")


def test_3mf_with_symlink_entry_is_archive(tmp_path, run_cli):
    import stat as stat_module

    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr(
            "[Content_Types].xml",
            '<?xml version="1.0"?><Types/>',
        )
        archive.writestr(
            "3D/3dmodel.model",
            '<model unit="millimeter" xmlns="http://schemas.microsoft.com/'
            '3dmanufacturing/core/2015/02"><resources/></model>',
        )
        link = zipfile.ZipInfo("3D/link.model")
        link.compress_type = zipfile.ZIP_STORED
        link.external_attr = (stat_module.S_IFLNK | 0o777) << 16
        archive.writestr(link, "3D/3dmodel.model")

    outcome = run_cli(buffer.getvalue(), "3mf")

    assert outcome.code == 0
    assert_rejection_shape(outcome.document, "E_ARCHIVE")


def test_3mf_with_duplicate_normalized_path_is_archive(tmp_path, run_cli):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr(
            "3D/3dmodel.model",
            '<model unit="millimeter" xmlns="http://schemas.microsoft.com/'
            '3dmanufacturing/core/2015/02"><resources/></model>',
        )
        archive.writestr("3D/./3dmodel.model", "<model/>")

    outcome = run_cli(buffer.getvalue(), "3mf")

    assert outcome.code == 0
    assert_rejection_shape(outcome.document, "E_ARCHIVE")


def test_mutated_inputs_never_crash_the_parser(run_cli):
    """Byte-level corruption must stay a result document (exit 0, one line)."""
    import random

    rng = random.Random(20261203)
    samples = {
        "stl": binary_stl(TETRA_VERTICES, TETRA_FACES),
        "obj": obj_mesh(CUBE_VERTICES, CUBE_FACES),
        "3mf": three_mf(),
    }
    for extension, base in samples.items():
        corpus = [bytearray(base) for _ in range(30)]
        corpus += [
            bytearray(rng.randrange(256) for _ in range(rng.randrange(0, 512)))
            for _ in range(20)
        ]
        for data in corpus:
            for _ in range(rng.randint(1, 5)):
                if not data:
                    break
                data[rng.randrange(len(data))] = rng.randrange(256)
            outcome = run_cli(bytes(data), extension)
            assert outcome.code == 0, (extension, outcome.code, outcome.stderr)
            assert set(outcome.document) in (
                set(ANALYSIS_KEYS),
                set(REJECTION_KEYS),
            )


def test_binary_stl_coordinate_over_magnitude_cap_is_geometry(run_cli):
    vertices = list(TETRA_VERTICES)
    vertices[3] = (150_000.0, 0.0, 0.0)
    outcome = run_cli(binary_stl(vertices, TETRA_FACES), "stl")

    assert outcome.code == 0
    assert_rejection_shape(outcome.document, "E_GEOMETRY")


def test_obj_with_mtllib_is_ref(run_cli):
    payload = obj_mesh(
        CUBE_VERTICES, CUBE_FACES, prefix="mtllib cube.mtl\nusemtl steel\n"
    )
    outcome = run_cli(payload, "obj")

    assert outcome.code == 0
    assert_rejection_shape(outcome.document, "E_REF")


def test_obj_with_nan_vertex_is_geometry(run_cli):
    payload = obj_mesh(CUBE_VERTICES, CUBE_FACES, prefix="v nan 0 0\n")
    outcome = run_cli(payload, "obj")

    assert outcome.code == 0
    assert_rejection_shape(outcome.document, "E_GEOMETRY")


def test_obj_with_out_of_range_face_index_is_geometry(run_cli):
    payload = obj_mesh(CUBE_VERTICES, CUBE_FACES, prefix="f 1 2 99\n")
    outcome = run_cli(payload, "obj")

    assert outcome.code == 0
    assert_rejection_shape(outcome.document, "E_GEOMETRY")


def test_3mf_with_dtd_is_xml(run_cli):
    model = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<!DOCTYPE model [<!ENTITY boom "boom">]>'
        '<model unit="millimeter" '
        'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
        "<resources>&boom;</resources></model>"
    )
    outcome = run_cli(three_mf(model=model), "3mf")

    assert outcome.code == 0
    assert_rejection_shape(outcome.document, "E_XML")


def test_3mf_with_entity_expansion_is_xml(run_cli):
    model = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<!DOCTYPE model [<!ENTITY a "aaaaaaaaaa">'
        '<!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]>'
        '<model unit="millimeter" '
        'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
        "<resources>&b;</resources></model>"
    )
    outcome = run_cli(three_mf(model=model), "3mf")

    assert outcome.code == 0
    assert_rejection_shape(outcome.document, "E_XML")


def test_3mf_with_path_traversal_entry_is_archive(run_cli):
    payload = three_mf(extra_entries=[("../../escape.model", b"<model/>")])
    outcome = run_cli(payload, "3mf")

    assert outcome.code == 0
    assert_rejection_shape(outcome.document, "E_ARCHIVE")


def test_3mf_with_absolute_entry_path_is_archive(run_cli):
    payload = three_mf(extra_entries=[("/etc/3dmodel.model", b"<model/>")])
    outcome = run_cli(payload, "3mf")

    assert outcome.code == 0
    assert_rejection_shape(outcome.document, "E_ARCHIVE")


def test_3mf_over_ratio_entry_is_bomb(run_cli):
    # Deflate turns 4 MiB of zeros into a few KiB: ratio far over 20:1.
    payload = three_mf(extra_entries=[("3D/bomb.bin", b"\x00" * (4 * 1024 * 1024))])
    outcome = run_cli(payload, "3mf")

    assert outcome.code == 0
    assert_rejection_shape(outcome.document, "E_BOMB")


def test_3mf_that_is_not_a_zip_is_magic(run_cli):
    outcome = run_cli(b"<model/>" * 64, "3mf")

    assert outcome.code == 0
    assert_rejection_shape(outcome.document, "E_MAGIC")


def test_3mf_without_model_part_is_magic(run_cli):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("[Content_Types].xml", "<Types/>")
        archive.writestr("3D/other.model", "<model/>")
    outcome = run_cli(buffer.getvalue(), "3mf")

    assert outcome.code == 0
    assert_rejection_shape(outcome.document, "E_MAGIC")


def test_ascii_stl_that_lies_about_being_solid_is_magic(run_cli):
    outcome = run_cli(b"solid not-a-mesh\nthis is not an stl\n", "stl")

    assert outcome.code == 0
    assert_rejection_shape(outcome.document, "E_MAGIC")
