# Hostile *resource* input for the local runsc probe. It is not a mesh and the
# parser is never executed: the verifier replaces the sandbox argv with this
# program, inside the same OCI spec the runner uses, and asserts that the
# supervisor maps the cgroup kill (exit 137) to `resource_limit`.
import mmap

size = 2 * 1024 * 1024 * 1024
m = mmap.mmap(-1, size)
chunk = b"a" * (1024 * 1024)
for i in range(0, size, len(chunk)):
    m.seek(i)
    m.write(chunk)
print("allocated", size, flush=True)
