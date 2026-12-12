"""Inputs the parser must accept, with the geometry it must report."""

from __future__ import annotations

import pytest

from conftest import (
    CUBE_FACES,
    CUBE_VERTICES,
    TETRA_FACES,
    TETRA_VERTICES,
    assert_analysis_shape,
    assert_rejection_shape,
    ascii_stl,
    binary_stl,
    obj_mesh,
    three_mf,
    three_mf_model,
)


def test_binary_stl_tetrahedron_is_watertight_single_component(run_cli):
    outcome = run_cli(binary_stl(TETRA_VERTICES, TETRA_FACES), "stl")

    assert outcome.code == 0
    document = outcome.document
    assert_analysis_shape(document)
    assert document["result"] == "valid"
    assert document["unit"] == "mm"
    assert document["watertight"] is True
    assert document["manifold"] is True
    assert document["component_count"] == 1
    assert document["triangle_count"] == 4
    assert document["vertex_count"] == 4
    assert document["reasons"] == []
    assert document["bounds_mm"] == {"x": 10.0, "y": 10.0, "z": 10.0}
    # Regular tetrahedron with legs of 10 mm: a^3 / 6.
    assert document["volume_mm3"] == pytest.approx(1000.0 / 6.0, rel=1e-6)


def test_ascii_stl_tetrahedron_parses(run_cli):
    outcome = run_cli(ascii_stl(TETRA_VERTICES, TETRA_FACES), "stl")

    assert outcome.code == 0
    document = outcome.document
    assert_analysis_shape(document)
    assert document["result"] == "valid"
    assert document["watertight"] is True
    assert document["component_count"] == 1
    assert document["triangle_count"] == 4
    assert document["bounds_mm"] == {"x": 10.0, "y": 10.0, "z": 10.0}


def test_obj_cube_parses(run_cli):
    outcome = run_cli(obj_mesh(CUBE_VERTICES, CUBE_FACES), "obj")

    assert outcome.code == 0
    document = outcome.document
    assert_analysis_shape(document)
    assert document["result"] == "valid"
    assert document["watertight"] is True
    assert document["manifold"] is True
    assert document["component_count"] == 1
    assert document["triangle_count"] == 12
    assert document["vertex_count"] == 8
    assert document["bounds_mm"] == {"x": 1.0, "y": 1.0, "z": 1.0}
    assert document["volume_mm3"] == pytest.approx(1.0, rel=1e-9)


def test_obj_open_shell_is_review_required(run_cli):
    # One triangle of the cube missing: valid geometry, open shell.
    outcome = run_cli(obj_mesh(CUBE_VERTICES, CUBE_FACES[:-1]), "obj")

    assert outcome.code == 0
    document = outcome.document
    assert_analysis_shape(document)
    assert document["result"] == "review_required"
    assert document["watertight"] is False
    assert document["volume_mm3"] == 0.0
    assert "open_shell" in document["reasons"]


def test_two_shells_report_two_components_and_review(run_cli):
    # Two disjoint tetrahedra, welded separately.
    vertices = TETRA_VERTICES + [(x + 100.0, y, z) for x, y, z in TETRA_VERTICES]
    faces = TETRA_FACES + [(a + 4, b + 4, c + 4) for a, b, c in TETRA_FACES]
    outcome = run_cli(binary_stl(vertices, faces), "stl")

    assert outcome.code == 0
    document = outcome.document
    assert document["result"] == "review_required"
    assert document["component_count"] == 2
    assert document["watertight"] is True
    assert "multi_shell" in document["reasons"]
    assert document["triangle_count"] == 8
    assert document["vertex_count"] == 8


def test_non_manifold_fan_reports_non_manifold(run_cli):
    # Three triangles share one edge: that edge has three faces.
    vertices = [
        (0.0, 0.0, 0.0),
        (10.0, 0.0, 0.0),
        (0.0, 10.0, 0.0),
        (0.0, -10.0, 0.0),
        (0.0, 0.0, 10.0),
    ]
    faces = [(0, 1, 2), (0, 1, 3), (0, 1, 4)]
    outcome = run_cli(binary_stl(vertices, faces), "stl")

    assert outcome.code == 0
    document = outcome.document
    assert document["result"] == "review_required"
    assert document["manifold"] is False
    assert "non_manifold" in document["reasons"]


def test_degenerate_mesh_is_geometry(run_cli):
    # All three vertices coincide: no extent, no surface.
    vertices = [(5.0, 5.0, 5.0)] * 3
    outcome = run_cli(binary_stl(vertices, [(0, 1, 2)]), "stl")

    assert outcome.code == 0
    assert_rejection_shape(outcome.document, "E_GEOMETRY")


def test_3mf_millimetre_cube_is_valid(run_cli):
    outcome = run_cli(three_mf(), "3mf")

    assert outcome.code == 0
    document = outcome.document
    assert_analysis_shape(document)
    assert document["result"] == "valid"
    assert document["unit"] == "mm"
    assert document["watertight"] is True
    assert document["bounds_mm"] == {"x": 1.0, "y": 1.0, "z": 1.0}
    assert document["volume_mm3"] == pytest.approx(1.0, rel=1e-9)


def test_3mf_inch_is_converted_to_millimetres(run_cli):
    model = three_mf_model(CUBE_VERTICES, CUBE_FACES, unit="inch")
    outcome = run_cli(three_mf(model=model), "3mf")

    assert outcome.code == 0
    document = outcome.document
    assert document["result"] == "valid"
    assert document["unit"] == "mm"
    assert document["bounds_mm"]["x"] == pytest.approx(25.4, rel=1e-9)
    assert document["volume_mm3"] == pytest.approx(25.4**3, rel=1e-6)


def test_3mf_unknown_unit_forces_review(run_cli):
    model = three_mf_model(CUBE_VERTICES, CUBE_FACES, unit="furlong")
    outcome = run_cli(three_mf(model=model), "3mf")

    assert outcome.code == 0
    document = outcome.document
    assert document["result"] == "review_required"
    assert document["unit"] == "unknown"
    assert "unknown_unit" in document["reasons"]
    # Bounds stay as authored when the unit is unknown.
    assert document["bounds_mm"] == {"x": 1.0, "y": 1.0, "z": 1.0}


# --- volume sanity (§8.7.4 E8) -------------------------------------------
#
# Both fixtures are closed, manifold shells the parser must describe rather
# than refuse: the arithmetic is the evidence, so the verdict is "a person
# should look at this", not "malformed".


def _nested_cubes(sizes: list[float], *, invert_last: bool = False) -> tuple[list, list]:
    """Concentric cubes with outward faces; each is its own closed shell."""
    vertices: list[tuple[float, float, float]] = []
    faces: list[tuple[int, int, int]] = []
    for index, size in enumerate(sizes):
        offset = (max(sizes) - size) / 2
        base = len(vertices)
        vertices.extend(
            [
                (offset, offset, offset),
                (offset + size, offset, offset),
                (offset + size, offset + size, offset),
                (offset, offset + size, offset),
                (offset, offset, offset + size),
                (offset + size, offset, offset + size),
                (offset + size, offset + size, offset + size),
                (offset, offset + size, offset + size),
            ]
        )
        cube = [tuple(base + vertex for vertex in face) for face in CUBE_FACES]
        if invert_last and index == len(sizes) - 1:
            cube = [tuple(reversed(face)) for face in cube]
        faces.extend(cube)
    return vertices, faces


def test_watertight_shell_that_encloses_nothing_is_volume_ratio_low(run_cli):
    # A 10 mm cube with an almost identical inverted shell inside it: the
    # signed volume cancels to ~3e-5 mm3 for a 1000 mm3 box.
    vertices, faces = _nested_cubes([10.0, 9.9999999], invert_last=True)
    outcome = run_cli(obj_mesh(vertices, faces), "obj")

    assert outcome.code == 0
    document = outcome.document
    assert document["result"] == "review_required"
    assert document["watertight"] is True
    assert "volume_ratio_low" in document["reasons"]
    assert "volume_ratio_high" not in document["reasons"]


def test_watertight_shells_whose_volume_exceeds_their_box_is_volume_ratio_high(run_cli):
    # Eight concentric cubes: 3016 mm3 inside a 1000 mm3 bounding box, which a
    # single solid cannot have.
    vertices, faces = _nested_cubes([10.0, 9.0, 8.0, 7.0, 6.0, 5.0, 4.0, 3.0])
    outcome = run_cli(obj_mesh(vertices, faces), "obj")

    assert outcome.code == 0
    document = outcome.document
    assert document["result"] == "review_required"
    assert "volume_ratio_high" in document["reasons"]
    assert "multi_shell" in document["reasons"]
