"""Hard caps for the mesh parser.

Every value here mirrors the table in ``PROTOCOL.md`` ("Caps"). They are
constants, not configuration: raising one is a resource/security decision that
needs a PLAN.md §11 entry, so there is no env var, no file and no flag that can
change them at runtime.
"""

from __future__ import annotations

# --- input ---------------------------------------------------------------

#: Largest input the supervisor hands us, in bytes (25 MiB).
INPUT_MAX_BYTES = 25 * 1024 * 1024

#: Largest stdout document the protocol allows (64 KiB).
OUTPUT_MAX_BYTES = 64 * 1024

# --- mesh complexity -----------------------------------------------------

#: Triangles per mesh, and separately vertices per mesh.
MAX_TRIANGLES = 750_000
MAX_VERTICES = 750_000

#: Components we are willing to report (the contract caps the field too).
MAX_COMPONENTS_REPORTED = 10_000

# --- geometry ------------------------------------------------------------

#: Largest absolute coordinate, before unit conversion, in millimetres.
COORDINATE_MAGNITUDE_MM = 100_000.0

#: Largest extent the V1 result can express per axis (``bounds_mm`` max).
MAX_REPORTABLE_BOUND_MM = 200_000.0

#: Largest volume the V1 result can express (``volume_mm3`` max).
MAX_REPORTABLE_VOLUME_MM3 = 1e12

#: Extents at or below this are treated as degenerate, not as a valid box.
#: Kept at 1e-6 mm because reported bounds are rounded to six decimals: a
#: smaller extent would round to 0.0 and violate the contract's "not degenerate"
#: refinement after we had already accepted the mesh.
MIN_EXTENT_MM = 1e-6

#: Volume-to-bounds sanity ratios (§8.7.4 E8), applied to a watertight mesh
#: only — an open shell's volume is 0.0 by rule and is already `open_shell`.
#:
#: Below the first is a shell that encloses almost nothing for the box it spans
#: (a collapsed or inverted surface); above the second is a surface whose signed
#: volume cannot belong to one solid (overlapping or self-intersecting shells).
#: Both route to human review, never to an automatic rejection: the parser has
#: measured something real and is saying it does not trust the arithmetic.
VOLUME_RATIO_MIN = 1e-6
VOLUME_RATIO_MAX = 3.0

# --- 3MF archive ---------------------------------------------------------

#: ZIP entries in a 3MF package.
ZIP_MAX_ENTRIES = 256

#: Uncompressed bytes in one ZIP entry (32 MiB).
ZIP_ENTRY_MAX_BYTES = 32 * 1024 * 1024

#: Uncompressed bytes across all ZIP entries (128 MiB).
ZIP_TOTAL_MAX_BYTES = 128 * 1024 * 1024

#: Allowed expansion ratio, ``uncompressed / compressed`` (20:1).
ZIP_MAX_RATIO = 20.0

#: Path components and encoded path length in the ZIP central directory.
ZIP_MAX_PATH_DEPTH = 8
ZIP_MAX_PATH_BYTES = 240

#: Compression methods we accept: stored and deflate.
ZIP_ALLOWED_COMPRESSION = (0, 8)

# --- XML (3MF parts) -----------------------------------------------------

#: Largest single XML part we will parse (32 MiB, equal to one ZIP entry).
#:
#: Measured 2026-12-03 (item 2569, D-59): the old 10 MiB was a planner number
#: that silently capped 3MF at ~155k grid triangles — a 200k-triangle model is
#: a 13.6 MB part and was refused `E_XML` although the 25 MiB intake policy
#: says it is in scope. The entry cap is already 32 MiB, so a part can never be
#: larger than this; parsing one costs ~0.4 s of streaming.
XML_PART_MAX_BYTES = 32 * 1024 * 1024

#: Element nesting depth.
XML_MAX_DEPTH = 64

#: Elements per part, derived from memory, not from bytes (D-59).
#:
#: Measured on the real loader (lxml + trimesh, `tools/measure_3mf_budget.py`):
#: peak RSS = 72 MiB + 1.46 MiB per 1,000 elements, so 600,000 elements is
#: ~0.95 GiB — 62% of the 1.5 GiB sandbox (item 2568) — and still ~1.2 GiB if a
#: real file's attribute strings run 30% heavier than the generator's. The
#: previous 2,000,000 was 2.5x beyond what the sandbox can hold: a legal
#: 750k-triangle mesh (1.12M elements) already peaks at 1.71 GiB, which is why
#: the element cap — not the triangle cap — bounds a 3MF. Bytes cannot be the
#: cap here: 4-byte `<v/>` elements carry no attributes, so a 10 MiB part could
#: hold 2.6M of them.
XML_MAX_ELEMENTS = 600_000

#: Attributes per element.
XML_MAX_ATTRIBUTES = 32

# --- text formats --------------------------------------------------------

#: Longest line in an OBJ file (bytes, excluding the newline).
OBJ_MAX_LINE_BYTES = 8 * 1024

#: Longest line in an ASCII STL (bytes, excluding the newline).
STL_ASCII_MAX_LINE_BYTES = 8 * 1024

#: Largest ``f`` statement (index count) accepted in an OBJ file.
OBJ_MAX_FACE_ARITY = 1024

# --- time ----------------------------------------------------------------

#: The parser's own wall-clock budget, below the supervisor's 60 s SIGKILL.
PARSE_DEADLINE_SECONDS = 55.0
