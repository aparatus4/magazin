"""Sandboxed mesh parser for the FORMA private media worker.

The process contract lives in ``PROTOCOL.md`` next to this package; the output
document must validate against ``MeshAnalysisResultSchema`` in
``packages/contracts/src/mesh-analysis.ts``.
"""

__all__ = ["__version__"]

# Medusa keeps an allowlist of parser versions: bumping this is a deployment
# decision, not a refactor (PROTOCOL.md, "Output document").
__version__ = "1.0.0"
