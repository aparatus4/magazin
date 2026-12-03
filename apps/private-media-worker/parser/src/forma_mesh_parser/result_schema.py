"""The one-line result document: constructor and strict validator.

The authoritative definition is ``MeshAnalysisResultSchema`` in
``packages/contracts/src/mesh-analysis.ts``. Both of its shapes are ``.strict()``
and every nested object is strict too, so an extra key anywhere makes the
document invalid. Everything this module emits goes through :func:`validate`
first: we would rather exit 4 than hand the supervisor a document Medusa will
reject.
"""

from __future__ import annotations

import json
import math
import re
from typing import Any, Iterable, Mapping, Sequence

from . import __version__
from .limits import (
    MAX_COMPONENTS_REPORTED,
    MAX_REPORTABLE_BOUND_MM,
    MAX_REPORTABLE_VOLUME_MM3,
    OUTPUT_MAX_BYTES,
)

SCHEMA_VERSION = 1
PARSER_VERSION = __version__

#: ``MESH_VALID_RESULTS`` in mesh-analysis.ts.
MESH_VALID_RESULTS: tuple[str, ...] = ("valid", "review_required")

#: ``MESH_UNITS`` in mesh-analysis.ts.
MESH_UNITS: tuple[str, ...] = ("mm", "inch", "unknown")

#: ``MESH_REVIEW_REASONS`` in mesh-analysis.ts.
MESH_REVIEW_REASONS: tuple[str, ...] = (
    "unknown_unit",
    "non_manifold",
    "open_shell",
    "multi_shell",
    "volume_ratio_low",
    "volume_ratio_high",
    "near_build_limit",
)

#: ``MESH_REJECTION_REASONS`` in mesh-analysis.ts (PROTOCOL.md vocabulary).
MESH_REJECTION_REASONS: tuple[str, ...] = (
    "E_SIZE",
    "E_MAGIC",
    "E_ARCHIVE",
    "E_BOMB",
    "E_XML",
    "E_REF",
    "E_COMPLEXITY",
    "E_GEOMETRY",
    "E_TIMEOUT",
    "E_RESULT",
)

_SHA256_RE = re.compile(r"^[a-f0-9]{64}$")
_UUID_RE = re.compile(
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-"
    r"[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$"
)
_VERSION_RE = re.compile(r"^\d+\.\d+\.\d+$")

_BASE_KEYS = frozenset(
    {
        "schema_version",
        "job_id",
        "asset_id",
        "spec_revision",
        "input_sha256",
        "parser_version",
    }
)
_ANALYSIS_KEYS = _BASE_KEYS | frozenset(
    {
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
)
_REJECTION_KEYS = _BASE_KEYS | frozenset({"result", "reason"})
_BOUNDS_KEYS = frozenset({"x", "y", "z"})


class ResultSchemaError(ValueError):
    """The document we were about to emit would not validate."""


def is_uuid(value: str) -> bool:
    return isinstance(value, str) and _UUID_RE.match(value) is not None


def is_sha256(value: str) -> bool:
    return isinstance(value, str) and _SHA256_RE.match(value) is not None


# --- construction --------------------------------------------------------


def rejection_document(
    *,
    job_id: str,
    asset_id: str,
    spec_revision: int,
    input_sha256: str,
    reason: str,
) -> dict[str, Any]:
    if reason not in MESH_REJECTION_REASONS:
        raise ResultSchemaError(f"unknown rejection reason: {reason!r}")
    document = {
        "schema_version": SCHEMA_VERSION,
        "job_id": job_id,
        "asset_id": asset_id,
        "spec_revision": spec_revision,
        "input_sha256": input_sha256,
        "parser_version": PARSER_VERSION,
        "result": "rejected",
        "reason": reason,
    }
    validate(document)
    return document


def analysis_document(
    *,
    job_id: str,
    asset_id: str,
    spec_revision: int,
    input_sha256: str,
    unit: str,
    bounds_mm: Sequence[float],
    volume_mm3: float,
    vertex_count: int,
    triangle_count: int,
    component_count: int,
    watertight: bool,
    manifold: bool,
    reasons: Iterable[str],
) -> dict[str, Any]:
    ordered = [reason for reason in MESH_REVIEW_REASONS if reason in set(reasons)]
    document = {
        "schema_version": SCHEMA_VERSION,
        "job_id": job_id,
        "asset_id": asset_id,
        "spec_revision": spec_revision,
        "input_sha256": input_sha256,
        "parser_version": PARSER_VERSION,
        "result": "review_required" if ordered else "valid",
        "unit": unit,
        "bounds_mm": {
            "x": _clean_float(bounds_mm[0]),
            "y": _clean_float(bounds_mm[1]),
            "z": _clean_float(bounds_mm[2]),
        },
        "volume_mm3": _clean_float(volume_mm3),
        "vertex_count": int(vertex_count),
        "triangle_count": int(triangle_count),
        "component_count": int(component_count),
        "watertight": bool(watertight),
        "manifold": bool(manifold),
        "reasons": ordered,
    }
    validate(document)
    return document


def _clean_float(value: float) -> float:
    number = float(value)
    if not math.isfinite(number):
        raise ResultSchemaError("non-finite number in result document")
    # Six decimals is well inside every tolerance downstream and keeps the
    # document small; the sign of zero is normalised because JSON has one zero.
    number = round(number, 6)
    return 0.0 if number == 0.0 else number


# --- serialisation -------------------------------------------------------


def to_json_line(document: Mapping[str, Any]) -> str:
    validate(document)
    line = json.dumps(document, ensure_ascii=True, separators=(",", ":"), allow_nan=False)
    if len(line.encode("utf-8")) > OUTPUT_MAX_BYTES:
        raise ResultSchemaError("result document exceeds the 64 KiB contract")
    return line


# --- validation ----------------------------------------------------------


def _expect_keys(document: Mapping[str, Any], keys: frozenset[str], shape: str) -> None:
    actual = set(document)
    if actual != set(keys):
        missing = sorted(set(keys) - actual)
        extra = sorted(actual - set(keys))
        raise ResultSchemaError(f"{shape} keys mismatch (missing={missing}, extra={extra})")


def _number(value: Any, field: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ResultSchemaError(f"{field} must be a number")
    number = float(value)
    if not math.isfinite(number):
        raise ResultSchemaError(f"{field} must be finite")
    return number


def _integer(value: Any, field: str, *, minimum: int, maximum: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise ResultSchemaError(f"{field} must be an integer")
    if not minimum <= value <= maximum:
        raise ResultSchemaError(f"{field} out of range: {value}")
    return value


def validate(document: Mapping[str, Any]) -> None:
    """Raise :class:`ResultSchemaError` unless ``document`` validates."""
    if not isinstance(document, Mapping):
        raise ResultSchemaError("result document must be an object")

    result = document.get("result")
    if result == "rejected":
        _expect_keys(document, _REJECTION_KEYS, "rejected")
        _validate_base(document)
        if document["reason"] not in MESH_REJECTION_REASONS:
            raise ResultSchemaError(f"unknown rejection reason: {document['reason']!r}")
        return

    if result not in MESH_VALID_RESULTS:
        raise ResultSchemaError(f"unknown result discriminator: {result!r}")

    _expect_keys(document, _ANALYSIS_KEYS, "analysis")
    _validate_base(document)

    if document["unit"] not in MESH_UNITS:
        raise ResultSchemaError(f"unknown unit: {document['unit']!r}")

    bounds = document["bounds_mm"]
    if not isinstance(bounds, Mapping):
        raise ResultSchemaError("bounds_mm must be an object")
    if set(bounds) != set(_BOUNDS_KEYS):
        raise ResultSchemaError("bounds_mm must have exactly x, y, z")
    for axis in ("x", "y", "z"):
        value = _number(bounds[axis], f"bounds_mm.{axis}")
        if value < 0:
            raise ResultSchemaError(f"bounds_mm.{axis} must be non-negative")
        if value > MAX_REPORTABLE_BOUND_MM:
            raise ResultSchemaError(f"bounds_mm.{axis} exceeds the contract maximum")
    if max(float(bounds[axis]) for axis in ("x", "y", "z")) <= 0:
        raise ResultSchemaError("degenerate bounds")

    volume = _number(document["volume_mm3"], "volume_mm3")
    if volume < 0:
        raise ResultSchemaError("volume_mm3 must be non-negative")
    if volume > MAX_REPORTABLE_VOLUME_MM3:
        raise ResultSchemaError("volume_mm3 exceeds the contract maximum")

    _integer(document["vertex_count"], "vertex_count", minimum=0, maximum=2_000_000)
    _integer(document["triangle_count"], "triangle_count", minimum=0, maximum=2_000_000)
    _integer(
        document["component_count"],
        "component_count",
        minimum=0,
        maximum=MAX_COMPONENTS_REPORTED,
    )

    for field in ("watertight", "manifold"):
        if not isinstance(document[field], bool):
            raise ResultSchemaError(f"{field} must be a boolean")

    reasons = document["reasons"]
    if not isinstance(reasons, list):
        raise ResultSchemaError("reasons must be an array")
    if len(reasons) > 8:
        raise ResultSchemaError("reasons is longer than the contract allows")
    seen: set[str] = set()
    for reason in reasons:
        if reason not in MESH_REVIEW_REASONS:
            raise ResultSchemaError(f"unknown review reason: {reason!r}")
        if reason in seen:
            raise ResultSchemaError(f"duplicate review reason: {reason!r}")
        seen.add(reason)


def _validate_base(document: Mapping[str, Any]) -> None:
    if document["schema_version"] != SCHEMA_VERSION:
        raise ResultSchemaError("schema_version must be 1")
    job_id = document["job_id"]
    if not is_uuid(job_id):
        raise ResultSchemaError("job_id must be a UUID")
    asset_id = document["asset_id"]
    if not isinstance(asset_id, str) or not 1 <= len(asset_id) <= 128:
        raise ResultSchemaError("asset_id must be a 1..128 character string")
    spec_revision = document["spec_revision"]
    if isinstance(spec_revision, bool) or not isinstance(spec_revision, int) or spec_revision < 1:
        raise ResultSchemaError("spec_revision must be a positive integer")
    if not is_sha256(document["input_sha256"]):
        raise ResultSchemaError("input_sha256 must be 64 lowercase hex characters")
    if not isinstance(document["parser_version"], str) or not _VERSION_RE.match(
        document["parser_version"]
    ):
        raise ResultSchemaError("parser_version must be MAJOR.MINOR.PATCH")
