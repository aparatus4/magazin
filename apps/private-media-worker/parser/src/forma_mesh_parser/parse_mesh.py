"""Geometry: load a preflighted mesh with trimesh and describe it.

Two rules drive everything here:

* the loader is pinned (``process=False``, ``resolver=None``, ``allow_remote=False``)
  so nothing is fetched, repaired or resolved behind our back;
* vertices are welded **before** any topology test, because per-triangle
  (unwelded) indices make every STL look like an open shell.
"""

from __future__ import annotations

import io
import math
from dataclasses import dataclass

import numpy as np
import trimesh

from . import limits
from .preflight import Deadline, MeshSource, Rejection


@dataclass(frozen=True, slots=True)
class Geometry:
    """The numbers the result document is built from (already in millimetres)."""

    unit: str
    bounds_mm: tuple[float, float, float]
    volume_mm3: float
    vertex_count: int
    triangle_count: int
    component_count: int
    watertight: bool
    manifold: bool
    reasons: tuple[str, ...]


def analyse(data: bytes, source: MeshSource, deadline: Deadline) -> Geometry:
    """Describe ``data``; raise :class:`Rejection` for anything undescribable."""
    mesh = _load(data, source)
    try:
        return _describe(mesh, source, deadline)
    except Rejection:
        raise
    except MemoryError:
        raise
    except Exception:
        # We loaded something but cannot describe it truthfully.
        raise Rejection("E_RESULT") from None


def _describe(mesh: trimesh.Trimesh, source: MeshSource, deadline: Deadline) -> Geometry:
    # Sanity checks run on the *unwelded* arrays first: a NaN must not reach
    # the weld (numpy would just warn and cast), and a 750k-triangle STL has
    # 2.25M raw vertices, so the vertex cap is a post-weld rule only.
    faces = np.asarray(mesh.faces, dtype=np.int64)
    vertices = np.asarray(mesh.vertices, dtype=np.float64)
    if faces.shape[0] == 0 or vertices.shape[0] < 3:
        raise Rejection("E_GEOMETRY")
    if faces.shape[0] > limits.MAX_TRIANGLES:
        raise Rejection("E_COMPLEXITY")
    if int(faces.min()) < 0 or int(faces.max()) >= vertices.shape[0]:
        raise Rejection("E_GEOMETRY")
    if not np.isfinite(vertices).all():
        raise Rejection("E_GEOMETRY")
    if float(np.abs(vertices).max()) > limits.COORDINATE_MAGNITUDE_MM:
        raise Rejection("E_GEOMETRY")

    # Deterministic weld, then report post-weld counts (PROTOCOL.md, geometry 2).
    mesh.merge_vertices()
    deadline.check()

    faces = np.asarray(mesh.faces, dtype=np.int64)
    vertices = np.asarray(mesh.vertices, dtype=np.float64)
    triangle_count = int(faces.shape[0])
    vertex_count = int(vertices.shape[0])

    if triangle_count == 0 or vertex_count < 3:
        raise Rejection("E_GEOMETRY")
    if triangle_count > limits.MAX_TRIANGLES or vertex_count > limits.MAX_VERTICES:
        raise Rejection("E_COMPLEXITY")
    if int(faces.min()) < 0 or int(faces.max()) >= vertex_count:
        raise Rejection("E_GEOMETRY")

    watertight = bool(mesh.is_watertight)
    manifold = _is_manifold(faces, vertex_count)
    component_count = _count_components(mesh, triangle_count)
    deadline.check()

    scale = float(source.unit_scale)
    # The magnitude cap is in millimetres, so it applies after unit conversion.
    if float(np.abs(vertices).max()) * scale > limits.COORDINATE_MAGNITUDE_MM:
        raise Rejection("E_GEOMETRY")
    bounds = np.asarray(mesh.bounds, dtype=np.float64)
    extents = (bounds[1] - bounds[0]) * scale
    if not np.isfinite(extents).all():
        raise Rejection("E_GEOMETRY")
    if float(extents.max()) > limits.MAX_REPORTABLE_BOUND_MM:
        raise Rejection("E_GEOMETRY")
    if float(extents.max()) <= limits.MIN_EXTENT_MM:
        raise Rejection("E_GEOMETRY")

    # A volume for an open shell would be invented; the contract has no
    # "unknown" value, so it is 0.0 by rule (PROTOCOL.md, geometry 3).
    volume = float(abs(mesh.volume)) if watertight else 0.0
    if not math.isfinite(volume):
        raise Rejection("E_GEOMETRY")
    volume *= scale**3
    if volume > limits.MAX_REPORTABLE_VOLUME_MM3:
        # Unrepresentable in V1: no field can carry it, so it cannot be described.
        raise Rejection("E_GEOMETRY")

    reasons: list[str] = []
    if source.unit == "unknown":
        reasons.append("unknown_unit")
    if not manifold:
        reasons.append("non_manifold")
    if not watertight:
        reasons.append("open_shell")
    if component_count > 1:
        reasons.append("multi_shell")

    # §8.7.4 E8's sanity ratios, on a watertight mesh only: an open shell's
    # volume is 0.0 by rule, so a ratio against it would say "almost nothing"
    # about a model that already says `open_shell`. The ratio is scale-free, so
    # it is computed on the millimetre values the result will carry.
    if watertight and volume > 0:
        bx, by, bz = (float(extents[0]), float(extents[1]), float(extents[2]))
        bounds_volume = max(bx * by * bz, 1e-9)
        if volume / bounds_volume < limits.VOLUME_RATIO_MIN:
            reasons.append("volume_ratio_low")
        if volume > bounds_volume * limits.VOLUME_RATIO_MAX:
            reasons.append("volume_ratio_high")

    return Geometry(
        unit=source.unit,
        bounds_mm=(float(extents[0]), float(extents[1]), float(extents[2])),
        volume_mm3=volume,
        vertex_count=vertex_count,
        triangle_count=triangle_count,
        component_count=component_count,
        watertight=watertight,
        manifold=manifold,
        reasons=tuple(reasons),
    )


def _load(data: bytes, source: MeshSource) -> trimesh.Trimesh:
    """Parse ``data`` into one (unwelded) Trimesh, never touching the network."""
    try:
        loaded = trimesh.load(
            io.BytesIO(data),
            file_type=source.file_type,
            process=False,
            resolver=None,
            allow_remote=False,
        )
    except MemoryError:
        raise
    except Exception:
        # A format defect trimesh cannot read is a property of the file.
        raise Rejection("E_GEOMETRY") from None

    if isinstance(loaded, trimesh.Scene):
        if not loaded.geometry:
            raise Rejection("E_GEOMETRY")
        try:
            mesh = loaded.to_mesh()
        except MemoryError:
            raise
        except Exception:
            raise Rejection("E_GEOMETRY") from None
    else:
        mesh = loaded

    if not isinstance(mesh, trimesh.Trimesh):
        # Point clouds, paths and anything else have no surface to describe.
        raise Rejection("E_GEOMETRY")
    return mesh


def _is_manifold(faces: np.ndarray, vertex_count: int) -> bool:
    """True when no edge is shared by more than two faces (PROTOCOL.md, 4)."""
    if faces.shape[0] == 0:
        return True
    edge_pairs = np.sort(
        faces[:, [0, 1, 1, 2, 2, 0]].reshape(-1, 2), axis=1
    )
    # One int64 key per edge: vectorised and exact for any legal index count.
    keys = edge_pairs[:, 0] * vertex_count + edge_pairs[:, 1]
    _, counts = np.unique(keys, return_counts=True)
    return bool(counts.size == 0 or int(counts.max()) <= 2)


def _count_components(mesh: trimesh.Trimesh, triangle_count: int) -> int:
    """Connected components over the welded face graph, capped for reporting."""
    if triangle_count == 0:
        return 0
    adjacency = np.asarray(mesh.face_adjacency, dtype=np.int64)
    components = trimesh.graph.connected_components(
        adjacency, nodes=np.arange(triangle_count, dtype=np.int64), min_len=1
    )
    return min(len(components), limits.MAX_COMPONENTS_REPORTED)
