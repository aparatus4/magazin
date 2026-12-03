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
