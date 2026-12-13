"""CLI entry point: argv in, one JSON line out, exit codes per PROTOCOL.md.

Exit codes are the contract, not a convenience:

* 0 — a result document on stdout, for accepted *and* rejected input;
* 2 — usage error (bad arguments from the supervisor);
* 3 — input unreadable, or its digest disagrees with ``--expected-sha256``;
* 4 — internal error in preflight or parse.

Nothing but the single JSON line may reach stdout; diagnostics go to stderr.
"""

from __future__ import annotations

import argparse
import hashlib
import os
import sys
from typing import Sequence

from . import limits, preflight, result_schema
from .parse_mesh import analyse

EXIT_OK = 0
EXIT_USAGE = 2
EXIT_INPUT = 3
EXIT_INTERNAL = 4

_CHUNK = 1 << 20


class _InputTooLarge(Exception):
    """The file grew past the cap between the stat and the read."""


class _InputUnreadable(Exception):
    """The input could not be read at all."""


def _diagnose(message: str) -> None:
    # The supervisor only counts stderr bytes, never logs the content.
    print(f"forma_mesh_parser: {message}", file=sys.stderr)


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="forma_mesh_parser.main",
        description=(
            "Preflight and describe one customer mesh. Emits exactly one JSON "
            "document on stdout; see PROTOCOL.md."
        ),
        allow_abbrev=False,
    )
    parser.add_argument("--input", required=True, metavar="PATH", help="absolute path to input.bin")
    parser.add_argument(
        "--extension",
        required=True,
        choices=("stl", "obj", "3mf"),
        help="declared format of the object",
    )
    parser.add_argument(
        "--expected-sha256",
        required=True,
        dest="expected_sha256",
        metavar="HEX64",
        help="64 lowercase hex characters",
    )
    parser.add_argument("--job-id", required=True, dest="job_id", metavar="UUID")
    parser.add_argument("--asset-id", required=True, dest="asset_id", metavar="STRING")
    parser.add_argument(
        "--spec-revision",
        required=True,
        dest="spec_revision",
        type=int,
        metavar="INT",
        help="positive integer",
    )
    return parser


def _parse_args(argv: Sequence[str] | None) -> argparse.Namespace:
    parser = _build_parser()
    args = parser.parse_args(argv)
    if not result_schema.is_sha256(args.expected_sha256):
        parser.error("--expected-sha256 must be 64 lowercase hex characters")
    if not result_schema.is_uuid(args.job_id):
        parser.error("--job-id must be a UUID")
    if not isinstance(args.asset_id, str) or not 1 <= len(args.asset_id) <= 128:
        parser.error("--asset-id must be 1..128 characters")
    if args.spec_revision < 1:
        parser.error("--spec-revision must be a positive integer")
    if not args.input:
        parser.error("--input must be a path")
    return args


def _sha256_file(path: str) -> str:
    digest = hashlib.sha256()
    try:
        with open(path, "rb") as handle:
            while True:
                chunk = handle.read(_CHUNK)
                if not chunk:
                    break
                digest.update(chunk)
    except OSError as exc:
        raise _InputUnreadable(str(exc)) from None
    return digest.hexdigest()


def _read_capped(path: str, limit: int) -> bytes:
    try:
        with open(path, "rb") as handle:
            data = handle.read(limit + 1)
    except OSError as exc:
        raise _InputUnreadable(str(exc)) from None
    if len(data) > limit:
        raise _InputTooLarge()
    return data


def _emit(document: dict) -> None:
    line = result_schema.to_json_line(document)
    sys.stdout.write(line + "\n")
    sys.stdout.flush()


def _reject(args: argparse.Namespace, digest: str, reason: str) -> int:
    _emit(
        result_schema.rejection_document(
            job_id=args.job_id,
            asset_id=args.asset_id,
            spec_revision=args.spec_revision,
            input_sha256=digest,
            reason=reason,
        )
    )
    return EXIT_OK


def _execute(args: argparse.Namespace) -> int:
    try:
        size = os.stat(args.input).st_size
        digest = _sha256_file(args.input)
    except (OSError, _InputUnreadable) as exc:
        _diagnose(f"input unreadable: {exc}")
        return EXIT_INPUT

    # Integrity before analysis: a substituted input is never reported as
    # analysed, and the digest we report is the one this process measured.
    if digest != args.expected_sha256:
        _diagnose("input digest does not match --expected-sha256")
        return EXIT_INPUT

    if size > limits.INPUT_MAX_BYTES:
        _diagnose("input larger than 25 MiB")
        return _reject(args, digest, "E_SIZE")

    try:
        data = _read_capped(args.input, limits.INPUT_MAX_BYTES)
    except _InputUnreadable as exc:
        _diagnose(f"input unreadable: {exc}")
        return EXIT_INPUT
    except _InputTooLarge:
        _diagnose("input grew past the 25 MiB cap while being read")
        return EXIT_INPUT

    if len(data) != size:
        _diagnose("input changed size while being read")
        return EXIT_INPUT

    deadline = preflight.Deadline(limits.PARSE_DEADLINE_SECONDS)
    try:
        source = preflight.inspect(data, args.extension, deadline)
        geometry = analyse(data, source, deadline)
    except preflight.Rejection as rejection:
        _diagnose(f"rejected: {rejection.code}")
        return _reject(args, digest, rejection.code)

    _emit(
        result_schema.analysis_document(
            job_id=args.job_id,
            asset_id=args.asset_id,
            spec_revision=args.spec_revision,
            input_sha256=digest,
            unit=geometry.unit,
            bounds_mm=geometry.bounds_mm,
            volume_mm3=geometry.volume_mm3,
            vertex_count=geometry.vertex_count,
            triangle_count=geometry.triangle_count,
            component_count=geometry.component_count,
            watertight=geometry.watertight,
            manifold=geometry.manifold,
            reasons=geometry.reasons,
        )
    )
    return EXIT_OK


def main(argv: Sequence[str] | None = None) -> int:
    args = _parse_args(argv)
    try:
        return _execute(args)
    except SystemExit:
        raise
    except MemoryError:
        _diagnose("out of memory")
        return EXIT_INTERNAL
    except BaseException as exc:  # noqa: BLE001 - exit 4 is the contract
        _diagnose(f"internal error: {type(exc).__name__}: {exc}")
        return EXIT_INTERNAL


def entrypoint() -> None:
    raise SystemExit(main())


if __name__ == "__main__":
    raise SystemExit(main())
