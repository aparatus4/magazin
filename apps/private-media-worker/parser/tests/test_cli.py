"""End-to-end CLI behaviour: one JSON line, and the exit codes of PROTOCOL.md."""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys

import pytest

from conftest import (
    ASSET_ID,
    JOB_ID,
    SPEC_REVISION,
    TETRA_FACES,
    TETRA_VERTICES,
    assert_analysis_shape,
    binary_stl,
    sha256_hex,
)

from forma_mesh_parser import __version__, result_schema


def _allowlisted_env() -> dict[str, str]:
    # PROTOCOL.md: PATH, HOME, TMPDIR, LANG=C, PYTHONDONTWRITEBYTECODE=1 only.
    env = {
        "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
        "HOME": os.environ.get("HOME", "/tmp"),
        "TMPDIR": os.environ.get("TMPDIR", "/tmp"),
        "LANG": "C",
        "PYTHONDONTWRITEBYTECODE": "1",
    }
    return env


def test_cli_subprocess_emits_one_json_line(tmp_path):
    data = binary_stl(TETRA_VERTICES, TETRA_FACES)
    path = tmp_path / "input.bin"
    path.write_bytes(data)

    argv = [
        sys.executable,
        "-m",
        "forma_mesh_parser.main",
        "--input",
        str(path),
        "--extension",
        "stl",
        "--expected-sha256",
        hashlib.sha256(data).hexdigest(),
        "--job-id",
        JOB_ID,
        "--asset-id",
        ASSET_ID,
        "--spec-revision",
        str(SPEC_REVISION),
    ]
    completed = subprocess.run(
        argv,
        capture_output=True,
        text=True,
        env=_allowlisted_env(),
        timeout=120,
        check=False,
    )

    assert completed.returncode == 0, completed.stderr
    assert completed.stdout.endswith("\n")
    lines = completed.stdout.splitlines()
    assert len(lines) == 1, f"stdout must be exactly one line, got {lines!r}"

    document = json.loads(lines[0])
    assert_analysis_shape(document)
    assert document["result"] == "valid"
    assert document["input_sha256"] == hashlib.sha256(data).hexdigest()
    assert document["parser_version"] == __version__


def test_cli_subprocess_rejection_also_exits_zero(tmp_path):
    path = tmp_path / "input.bin"
    path.write_bytes(b"not a mesh at all")
    argv = [
        sys.executable,
        "-m",
        "forma_mesh_parser.main",
        "--input",
        str(path),
        "--extension",
        "stl",
        "--expected-sha256",
        sha256_hex(b"not a mesh at all"),
        "--job-id",
        JOB_ID,
        "--asset-id",
        ASSET_ID,
        "--spec-revision",
        "1",
    ]
    completed = subprocess.run(
        argv,
        capture_output=True,
        text=True,
        env=_allowlisted_env(),
        timeout=120,
        check=False,
    )

    assert completed.returncode == 0, completed.stderr
    assert len(completed.stdout.splitlines()) == 1
    assert json.loads(completed.stdout)["reason"] == "E_MAGIC"


def test_digest_mismatch_exits_three(run_cli):
    outcome = run_cli(
        binary_stl(TETRA_VERTICES, TETRA_FACES),
        "stl",
        expected_sha256="0" * 64,
    )

    assert outcome.code == 3
    assert outcome.stdout == ""


def test_missing_input_exits_three(tmp_path, capsys):
    from forma_mesh_parser import main as cli

    argv = [
        "--input",
        str(tmp_path / "absent.bin"),
        "--extension",
        "stl",
        "--expected-sha256",
        "0" * 64,
        "--job-id",
        JOB_ID,
        "--asset-id",
        ASSET_ID,
        "--spec-revision",
        "1",
    ]
    assert cli.main(argv) == 3
    assert capsys.readouterr().out == ""


@pytest.mark.parametrize(
    "overrides",
    [
        {"--extension": "step"},
        {"--expected-sha256": "ABC"},
        {"--job-id": "not-a-uuid"},
        {"--asset-id": ""},
        {"--spec-revision": "0"},
    ],
)
def test_usage_errors_exit_two(tmp_path, capsys, overrides):
    from forma_mesh_parser import main as cli

    path = tmp_path / "input.bin"
    path.write_bytes(b"x")
    argv = {
        "--input": str(path),
        "--extension": "stl",
        "--expected-sha256": "a" * 64,
        "--job-id": JOB_ID,
        "--asset-id": ASSET_ID,
        "--spec-revision": "1",
    }
    argv.update(overrides)
    flat = [item for pair in argv.items() for item in pair]

    with pytest.raises(SystemExit) as excinfo:
        cli.main(flat)
    assert excinfo.value.code == 2
    assert capsys.readouterr().out == ""


def test_help_exits_zero():
    from forma_mesh_parser import main as cli

    with pytest.raises(SystemExit) as excinfo:
        cli.main(["--help"])
    assert excinfo.value.code == 0


def test_result_schema_is_strict_at_every_level():
    document = result_schema.rejection_document(
        job_id=JOB_ID,
        asset_id=ASSET_ID,
        spec_revision=1,
        input_sha256="a" * 64,
        reason="E_MAGIC",
    )
    document["extra"] = True
    with pytest.raises(result_schema.ResultSchemaError):
        result_schema.to_json_line(document)

    analysis = result_schema.analysis_document(
        job_id=JOB_ID,
        asset_id=ASSET_ID,
        spec_revision=1,
        input_sha256="a" * 64,
        unit="mm",
        bounds_mm=(1.0, 2.0, 3.0),
        volume_mm3=1.0,
        vertex_count=4,
        triangle_count=4,
        component_count=1,
        watertight=True,
        manifold=True,
        reasons=(),
    )
    analysis["bounds_mm"]["w"] = 4.0
    with pytest.raises(result_schema.ResultSchemaError):
        result_schema.validate(analysis)


def test_result_schema_rejects_unknown_reason():
    with pytest.raises(result_schema.ResultSchemaError):
        result_schema.rejection_document(
            job_id=JOB_ID,
            asset_id=ASSET_ID,
            spec_revision=1,
            input_sha256="a" * 64,
            reason="E_NOPE",
        )
