/**
 * One WebGL probe, shared by every 3D surface.
 *
 * A browser can exist and still refuse a context: a blocklisted GPU, Chrome's
 * SwiftShader policy (`--enable-unsafe-swiftshader` is required since 121 for
 * software WebGL), or — as on this workstation — ANGLE failing to bind to Mesa
 * llvmpipe with `BindToCurrentSequence failed`.
 *
 * Constructing `THREE.WebGLRenderer` in that state throws *and* logs two of its
 * own errors, once per stage. Probing first keeps the console honest and saves
 * the renderer chunk entirely: the poster under each stage is the design then.
 */
let cached: boolean | null = null;

export function supportsWebGL(): boolean {
  if (cached !== null) return cached;
  if (typeof document === "undefined") return false;

  try {
    const canvas = document.createElement("canvas");
    const context =
      canvas.getContext("webgl2") ??
      (canvas.getContext("webgl") as WebGLRenderingContext | null);
    cached = Boolean(context);
    if (context && "getExtension" in context) {
      context.getExtension("WEBGL_lose_context")?.loseContext();
    }
  } catch {
    cached = false;
  }

  return cached;
}
