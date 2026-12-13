# Hostile *boundary* input for the local runsc probe. It is not a mesh either:
# the verifier replaces the sandbox argv with this program, inside the same OCI
# spec the runner uses, and asserts that every attempt to leave the sandbox is
# refused — a TCP connection, a DNS lookup, the runner's secret through the
# environment and /proc/self/environ, and the host's own parser paths.
#
# It prints one JSON line and never a secret: names, booleans and errno only.
import json
import os
import socket

CANARY = os.environ.get("PARSER_PROBE_CANARY", "PARSER_RUNNER_SECRET")
EGRESS = [item for item in os.environ.get(
    "PARSER_PROBE_EGRESS", "10.0.0.1:53,1.1.1.1:53,127.0.0.1:8787"
).split(",") if item]
HOST_PATHS = [item for item in os.environ.get(
    "PARSER_PROBE_HOST_FILE",
    "/etc/forma-parser/runner.env,/var/lib/forma-parser/bundle/manifest.json,/var/lib/forma-parser/jobs",
).split(",") if item]


def attempt(work):
    try:
        return {"ok": True, "value": work()}
    except BaseException as exc:
        return {"ok": False, "error": type(exc).__name__, "errno": getattr(exc, "errno", None)}


def connect(target):
    host, _, port = target.rpartition(":")

    def work():
        sock = socket.create_connection((host, int(port)), timeout=2)
        sock.close()
        return "connected"

    outcome = attempt(work)
    outcome["target"] = target
    outcome["connected"] = bool(outcome.pop("ok", False)) and outcome.get("value") == "connected"
    return outcome


def keys(raw):
    return sorted(part.split(b"=", 1)[0].decode("utf-8", "replace") for part in raw.split(b"\x00") if b"=" in part)


def mounts():
    options = {}
    with open("/proc/mounts", "r", encoding="utf-8", errors="replace") as handle:
        for line in handle:
            fields = line.split()
            if len(fields) >= 4:
                options[fields[1]] = fields[3]
    return {"root": options.get("/"), "input": options.get("/input"), "count": len(options)}


environ_read = attempt(lambda: open("/proc/self/environ", "rb").read())
report = {
    "uid": os.getuid(),
    "gid": os.getgid(),
    "pid": os.getpid(),
    "egress": [connect(target) for target in EGRESS],
    "dns": attempt(lambda: socket.getaddrinfo("example.com", 443, type=socket.SOCK_STREAM)),
    "environ_keys": sorted(os.environ),
    "canary_key": CANARY,
    "canary_in_environ": CANARY in os.environ,
    "proc_environ_keys": keys(environ_read.get("value", b"")) if environ_read.get("ok") else [],
    "proc_environ_readable": bool(environ_read.get("ok")),
    "canary_in_proc_environ": bool(
        environ_read.get("ok") and CANARY.encode("utf-8") in environ_read.get("value", b"")
    ),
    # The size, never the bytes: a host file on this box can hold the secret.
    "host_paths": [
        {"path": path, **attempt(lambda path=path: len(open(path, "rb").read(64)))}
        for path in HOST_PATHS
    ],
    "input_entries": attempt(lambda: sorted(os.listdir("/input"))),
    "input_read": attempt(lambda: len(open("/input/input.bin", "rb").read(1))),
    "input_write": attempt(lambda: open("/input/probe.tmp", "wb").write(b"x")),
    "root_write": attempt(lambda: open("/usr/local/lib/probe.tmp", "wb").write(b"x")),
    "tmp_write": attempt(lambda: open("/tmp/probe.tmp", "wb").write(b"x")),
    "mounts": attempt(mounts),
    "pid1_cmdline": attempt(lambda: open("/proc/1/cmdline", "rb").read(96).decode("utf-8", "replace")),
}
print(json.dumps(report, sort_keys=True))
