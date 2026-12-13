"""Preflight: everything that must be decided before a mesh is allocated.

Nothing in this module may call ``trimesh``. Every check here runs on the raw
bytes or on a ZIP central directory, refuses hostile structure with a stable
rejection code, and only then hands a :class:`MeshSource` to ``parse_mesh``.

A rejection is a *result* (exit 0 with a JSON document), never an exception that
escapes the process: :class:`Rejection` is the only thing raised here.
"""

from __future__ import annotations

import io
import math
import stat
import struct
import time
import zipfile
import zlib
from dataclasses import dataclass

from defusedxml import ElementTree as DefusedElementTree

from . import limits

#: 3MF spec units, in millimetres. Anything else is ``unknown``.
_THREEMF_UNIT_SCALE = {
    "micron": 0.001,
    "millimeter": 1.0,
    "centimeter": 10.0,
    "inch": 25.4,
    "foot": 304.8,
    "meter": 1000.0,
}

_ARCHIVE_SUFFIXES = (".xml", ".model", ".rels")

_READ_CHUNK = 1 << 20


class Rejection(Exception):
    """A hostile or unusable input, carrying one rejection code."""

    __slots__ = ("code",)

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


class Deadline:
    """The parser's own wall-clock budget (below the supervisor's SIGKILL)."""

    __slots__ = ("_expires",)

    def __init__(self, seconds: float = limits.PARSE_DEADLINE_SECONDS) -> None:
        self._expires = time.monotonic() + seconds

    def check(self) -> None:
        if time.monotonic() > self._expires:
            raise Rejection("E_TIMEOUT")


@dataclass(frozen=True, slots=True)
class MeshSource:
    """What preflight learned about a file that passed every structural check."""

    extension: str
    file_type: str
    #: Reported unit: ``mm`` for anything we converted (or assume), otherwise
    #: ``unknown`` for a 3MF with a missing/unrecognised unit.
    unit: str
    #: Multiply authored coordinates by this to get millimetres.
    unit_scale: float


def inspect(data: bytes, extension: str, deadline: Deadline) -> MeshSource:
    """Validate ``data`` for ``extension`` and describe how to parse it."""
    if extension == "stl":
        return _inspect_stl(data, deadline)
    if extension == "obj":
        return _inspect_obj(data, deadline)
    if extension == "3mf":
        return _inspect_3mf(data, deadline)
    # main() rejects unknown extensions as a usage error before we get here.
    raise ValueError(f"unsupported extension: {extension!r}")


# --- STL -----------------------------------------------------------------


def _inspect_stl(data: bytes, deadline: Deadline) -> MeshSource:
    # A binary STL is allowed to start with "solid" in its 80-byte header, so a
    # "solid" prefix is only believed when the ASCII grammar actually holds up
    # and the binary length does not.
    if data.startswith(b"solid"):
        try:
            _scan_ascii_stl(data, deadline)
            return MeshSource("stl", "stl", "mm", 1.0)
        except Rejection as exc:
            if exc.code != "E_MAGIC":
                raise
    _check_binary_stl(data)
    return MeshSource("stl", "stl", "mm", 1.0)


def _check_binary_stl(data: bytes) -> None:
    if len(data) < 84:
        # Cannot carry a header and a count, let alone a triangle.
        raise Rejection("E_MAGIC")
    (count,) = struct.unpack_from("<I", data, 80)
    # Complexity is decided from the header alone, before the body is touched.
    if count > limits.MAX_TRIANGLES:
        raise Rejection("E_COMPLEXITY")
    if len(data) != 84 + 50 * count:
        raise Rejection("E_MAGIC")
    if count == 0:
        raise Rejection("E_GEOMETRY")


def _scan_ascii_stl(data: bytes, deadline: Deadline) -> None:
    facets = 0
    vertices = 0
    saw_endsolid = False
    saw_solid = False
    max_vertices = 3 * limits.MAX_TRIANGLES
    for index, raw in enumerate(io.BytesIO(data)):
        if len(raw) > limits.STL_ASCII_MAX_LINE_BYTES + 2:
            raise Rejection("E_MAGIC")
        line = raw.strip()
        if not line:
            continue
        if index % 1024 == 0:
            deadline.check()
        tokens = line.split()
        head = tokens[0].lower()
        if head == b"facet":
            facets += 1
            if facets > limits.MAX_TRIANGLES:
                raise Rejection("E_COMPLEXITY")
            if len(tokens) != 5 or tokens[1].lower() != b"normal":
                raise Rejection("E_MAGIC")
            _parse_floats(tokens[2:5], malformed="E_MAGIC")
        elif head == b"vertex":
            vertices += 1
            if vertices > max_vertices:
                raise Rejection("E_COMPLEXITY")
            if len(tokens) != 4:
                raise Rejection("E_MAGIC")
            _parse_floats(tokens[1:4], malformed="E_MAGIC")
        elif head == b"outer":
            if len(tokens) != 2 or tokens[1].lower() != b"loop":
                raise Rejection("E_MAGIC")
        elif head == b"endloop" or head == b"endfacet":
            if len(tokens) != 1:
                raise Rejection("E_MAGIC")
        elif head == b"solid":
            saw_solid = True
        elif head == b"endsolid":
            saw_endsolid = True
        else:
            raise Rejection("E_MAGIC")
    if not saw_solid or not saw_endsolid:
        raise Rejection("E_MAGIC")
    if facets == 0 or vertices != 3 * facets:
        raise Rejection("E_GEOMETRY")


# --- OBJ -----------------------------------------------------------------


def _inspect_obj(data: bytes, deadline: Deadline) -> MeshSource:
    vertices = 0
    texcoords = 0
    normals = 0
    triangles = 0
    for index, raw in enumerate(io.BytesIO(data)):
        # ``+2`` leaves room for a CRLF termination without relaxing the cap.
        if len(raw) > limits.OBJ_MAX_LINE_BYTES + 2:
            raise Rejection("E_MAGIC")
        if index % 1024 == 0:
            deadline.check()
        line = raw.split(b"#", 1)[0].strip()
        if not line:
            continue
        tokens = line.split()
        head = tokens[0]
        if head == b"v":
            # x y z, optionally w, optionally r g b for vertex colours.
            if not 4 <= len(tokens) <= 7:
                raise Rejection("E_GEOMETRY")
            _parse_floats(tokens[1:], malformed="E_MAGIC")
            vertices += 1
            if vertices > limits.MAX_VERTICES:
                raise Rejection("E_COMPLEXITY")
        elif head == b"vt":
            if not 2 <= len(tokens) <= 4:
                raise Rejection("E_GEOMETRY")
            _parse_floats(tokens[1:], malformed="E_MAGIC")
            texcoords += 1
        elif head == b"vn":
            if len(tokens) != 4:
                raise Rejection("E_GEOMETRY")
            _parse_floats(tokens[1:4], malformed="E_MAGIC")
            normals += 1
        elif head == b"f":
            arity = len(tokens) - 1
            if arity < 3:
                raise Rejection("E_GEOMETRY")
            if arity > limits.OBJ_MAX_FACE_ARITY:
                raise Rejection("E_COMPLEXITY")
            for token in tokens[1:]:
                _check_obj_index(token, vertices, texcoords, normals)
            triangles += arity - 2
            if triangles > limits.MAX_TRIANGLES:
                raise Rejection("E_COMPLEXITY")
        elif head in (b"mtllib", b"usemtl"):
            # An adjacent material file, or a material this mesh cannot resolve.
            raise Rejection("E_REF")
        elif head.lower().startswith(b"map_"):
            raise Rejection("E_REF")
        elif head in (
            b"o",
            b"g",
            b"s",
            b"l",
            b"p",
            b"vp",
            b"cstype",
            b"deg",
            b"bmat",
            b"step",
            b"curv",
            b"curv2",
            b"surf",
            b"parm",
            b"trim",
            b"hole",
            b"scrv",
            b"sp",
            b"end",
            b"con",
            b"mg",
            b"bevel",
            b"c_interp",
            b"d_interp",
            b"lod",
            b"shadow_obj",
            b"trace_obj",
            b"ctech",
            b"stech",
        ):
            continue
        else:
            # Unknown statement: harmless as long as nothing can be resolved
            # through it (the loader gets ``resolver=None``).
            continue
    if vertices < 3 or triangles < 1:
        raise Rejection("E_GEOMETRY")
    return MeshSource("obj", "obj", "mm", 1.0)


def _check_obj_index(token: bytes, vertices: int, texcoords: int, normals: int) -> None:
    parts = token.split(b"/")
    if not 1 <= len(parts) <= 3 or not parts[0]:
        # "f 1/2/3/4" and "f /2/3" are both malformed.
        raise Rejection("E_GEOMETRY")
    for value, available in (
        (parts[0], vertices),
        (parts[1] if len(parts) > 1 else b"", texcoords),
        (parts[2] if len(parts) > 2 else b"", normals),
    ):
        if not value:
            continue  # an omitted texture/normal index is legal
        index = _parse_obj_integer(value)
        if index == 0 or available == 0:
            raise Rejection("E_GEOMETRY")
        if index > available or -index > available:
            raise Rejection("E_GEOMETRY")


def _parse_obj_integer(token: bytes) -> int:
    try:
        return int(token)
    except ValueError:
        raise Rejection("E_GEOMETRY") from None


# --- 3MF -----------------------------------------------------------------


def _inspect_3mf(data: bytes, deadline: Deadline) -> MeshSource:
    if not data.startswith(b"PK\x03\x04"):
        # A 3MF is an OPC package, i.e. a ZIP. Empty archives also fail here.
        raise Rejection("E_MAGIC")
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
        infos = archive.infolist()
    except (zipfile.BadZipFile, zipfile.LargeZipFile, OSError, ValueError, NotImplementedError, zlib.error):
        raise Rejection("E_MAGIC") from None
    if not infos:
        raise Rejection("E_MAGIC")

    _check_archive(infos)
    _verify_payloads(archive, infos)

    model_parts = [info for info in infos if info.filename.lower() == "3d/3dmodel.model"]
    if not model_parts:
        # trimesh (the only loader in this process) resolves the model part by
        # this conventional name; anything else is a package we cannot describe.
        raise Rejection("E_MAGIC")

    unit_scale = 1.0
    unit = "unknown"
    unit_attr: str | None = None
    for info in infos:
        if not info.filename.lower().endswith(_ARCHIVE_SUFFIXES):
            continue
        if info.file_size > limits.XML_PART_MAX_BYTES:
            raise Rejection("E_XML")
        payload = _read_entry_bounded(archive, info, limits.XML_PART_MAX_BYTES)
        scanned_unit = _scan_xml(payload, deadline)
        if info is model_parts[0] and scanned_unit is not None:
            unit_attr = scanned_unit
    deadline.check()

    if unit_attr is not None:
        scale = _THREEMF_UNIT_SCALE.get(unit_attr.lower())
        if scale is not None:
            # Geometry is converted to millimetres, so the reported unit is mm.
            unit = "mm"
            unit_scale = scale
    return MeshSource("3mf", "3mf", unit, unit_scale)


def _check_archive(infos: list[zipfile.ZipInfo]) -> None:
    if len(infos) > limits.ZIP_MAX_ENTRIES:
        raise Rejection("E_ARCHIVE")
    seen: set[str] = set()
    total = 0
    for info in infos:
        name = info.filename
        if info.flag_bits & (0x1 | 0x20 | 0x40):
            # encrypted, "patched data", or strong encryption
            raise Rejection("E_ARCHIVE")
        if stat.S_ISLNK(info.external_attr >> 16):
            raise Rejection("E_ARCHIVE")  # symlink
        if info.compress_type not in limits.ZIP_ALLOWED_COMPRESSION:
            raise Rejection("E_ARCHIVE")
        normalized = _normalize_archive_path(name)
        if normalized in seen:
            raise Rejection("E_ARCHIVE")  # duplicate after normalisation
        seen.add(normalized)
        if info.file_size > limits.ZIP_ENTRY_MAX_BYTES:
            raise Rejection("E_ARCHIVE")

        total += info.file_size
        if total > limits.ZIP_TOTAL_MAX_BYTES:
            raise Rejection("E_BOMB")
        if info.file_size > 0:
            if info.compress_size <= 0:
                raise Rejection("E_BOMB")
            if info.file_size / info.compress_size > limits.ZIP_MAX_RATIO:
                raise Rejection("E_BOMB")


def _normalize_archive_path(name: str) -> str:
    if not name or "\x00" in name:
        raise Rejection("E_ARCHIVE")
    if name.startswith("/") or "\\" in name:
        raise Rejection("E_ARCHIVE")
    if len(name.encode("utf-8")) > limits.ZIP_MAX_PATH_BYTES:
        raise Rejection("E_ARCHIVE")
    raw_parts = name.split("/")
    if ":" in raw_parts[0]:
        raise Rejection("E_ARCHIVE")  # drive letter
    if any(part == ".." for part in raw_parts):
        raise Rejection("E_ARCHIVE")
    parts = [part for part in raw_parts if part not in ("", ".")]
    if not parts:
        raise Rejection("E_ARCHIVE")
    if len(parts) > limits.ZIP_MAX_PATH_DEPTH:
        raise Rejection("E_ARCHIVE")
    return "/".join(parts)


def _verify_payloads(archive: zipfile.ZipFile, infos: list[zipfile.ZipInfo]) -> None:
    """Decompress every entry once, under the caps, before any loader sees it.

    The central directory is attacker-controlled: a forged ``file_size`` would
    otherwise let a deflate stream expand past both the per-entry and total
    caps into trimesh's ``decompress`` step. Measuring the real expansion and
    comparing it to the declaration closes that hole, and the CRC check that
    ``zipfile`` does on a full read catches corruption while we are here.
    """
    budget = limits.ZIP_TOTAL_MAX_BYTES
    for info in infos:
        if info.is_dir():
            continue
        limit = min(limits.ZIP_ENTRY_MAX_BYTES, budget)
        actual = _measure_entry(archive, info, limit)
        if actual != info.file_size:
            raise Rejection("E_ARCHIVE")
        budget -= actual
        if budget < 0:  # pragma: no cover - the total check already covers it
            raise Rejection("E_BOMB")


def _measure_entry(archive: zipfile.ZipFile, info: zipfile.ZipInfo, limit: int) -> int:
    total = 0
    try:
        with archive.open(info) as handle:
            while True:
                chunk = handle.read(_READ_CHUNK)
                if not chunk:
                    break
                total += len(chunk)
                if total > limit:
                    raise Rejection("E_BOMB")
    except Rejection:
        raise
    except (
        zipfile.BadZipFile,
        OSError,
        EOFError,
        RuntimeError,
        ValueError,
        NotImplementedError,
        zlib.error,
    ):
        raise Rejection("E_ARCHIVE") from None
    return total


def _read_entry_bounded(
    archive: zipfile.ZipFile, info: zipfile.ZipInfo, limit: int
) -> bytes:
    """Read one entry with a hard byte limit.

    The central directory is the only thing we size entries from, but a hostile
    ZIP can under-declare ``file_size`` and still decompress to gigabytes. This
    reader therefore trusts the *limit*, not the metadata.
    """
    chunks: list[bytes] = []
    remaining = limit + 1
    try:
        with archive.open(info) as handle:
            while remaining > 0:
                chunk = handle.read(min(1 << 20, remaining))
                if not chunk:
                    break
                chunks.append(chunk)
                remaining -= len(chunk)
        if remaining <= 0:
            raise Rejection("E_BOMB")
    except Rejection:
        raise
    except (
        zipfile.BadZipFile,
        OSError,
        EOFError,
        RuntimeError,
        ValueError,
        NotImplementedError,
        zlib.error,
    ):
        raise Rejection("E_ARCHIVE") from None
    return b"".join(chunks)


def _scan_xml(payload: bytes, deadline: Deadline) -> str | None:
    """Parse one XML part with defusedxml, enforcing the XML caps.

    Returns the ``unit`` attribute of a ``<model>`` root, if this part is one.
    DTDs, entities and anything else defusedxml refuses become ``E_XML``.
    """
    depth = 0
    elements = 0
    unit: str | None = None
    first = True
    try:
        for event, element in DefusedElementTree.iterparse(
            io.BytesIO(payload),
            events=("start", "end"),
            forbid_dtd=True,
            forbid_entities=True,
            forbid_external=True,
        ):
            if event == "end":
                depth -= 1
                element.clear()
                continue
            depth += 1
            if depth > limits.XML_MAX_DEPTH:
                raise Rejection("E_XML")
            elements += 1
            if elements > limits.XML_MAX_ELEMENTS:
                raise Rejection("E_XML")
            if elements % 4096 == 0:
                deadline.check()
            attributes = element.attrib
            if len(attributes) > limits.XML_MAX_ATTRIBUTES:
                raise Rejection("E_XML")
            for key, value in attributes.items():
                local = key.rsplit("}", 1)[-1].lower()
                if local == "targetmode" and value.lower() == "external":
                    raise Rejection("E_REF")
                if local in ("target", "path") and (
                    "://" in value or value.startswith("//")
                ):
                    raise Rejection("E_REF")
            if first:
                first = False
                if _localname(element.tag) == "model":
                    unit = element.attrib.get("unit")
    except Rejection:
        raise
    except Exception:
        # DefusedXmlException (DTD/entities/external refs), ParseError,
        # UnicodeDecodeError and anything else the XML layer throws at us.
        raise Rejection("E_XML") from None
    return unit


def _localname(tag: object) -> str:
    if not isinstance(tag, str):
        return ""
    return tag.rsplit("}", 1)[-1].lower()


# --- shared --------------------------------------------------------------


def _parse_floats(tokens: list[bytes], *, malformed: str) -> list[float]:
    try:
        values = [float(token) for token in tokens]
    except (TypeError, ValueError):
        raise Rejection(malformed) from None
    for value in values:
        if not math.isfinite(value) or abs(value) > limits.COORDINATE_MAGNITUDE_MM:
            raise Rejection("E_GEOMETRY")
    return values
