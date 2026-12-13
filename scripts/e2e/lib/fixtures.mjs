/**
 * Fixtures for the journey suites, built in memory so the repository carries no
 * binary test blobs.
 *
 * The cube is a real binary STL: an 80-byte header, a triangle count, then 50
 * bytes per triangle (normal, three vertices, attribute word). 12 triangles over
 * a 10 mm cube — 684 bytes — is the smallest model that is a closed solid, which
 * is what makes the preview's triangle and extent reads checkable.
 */

const FLOAT = 4;
const TRIANGLE = 50;

/** A closed 10 mm cube, binary STL, unit-normal winding. */
export function binaryStlCube({ size = 10, name = "e2e-cube.stl" } = {}) {
  const half = size / 2;
  // prettier-ignore
  const corners = [
    [-half, -half, -half], [ half, -half, -half], [ half,  half, -half], [-half,  half, -half],
    [-half, -half,  half], [ half, -half,  half], [ half,  half,  half], [-half,  half,  half],
  ];
  // prettier-ignore
  const faces = [
    [0, 1, 2], [0, 2, 3], [4, 6, 5], [4, 7, 6],
    [0, 4, 5], [0, 5, 1], [1, 5, 6], [1, 6, 2],
    [2, 6, 7], [2, 7, 3], [3, 7, 4], [3, 4, 0],
  ];

  const buffer = Buffer.alloc(84 + faces.length * TRIANGLE);
  buffer.write("FORMA e2e fixture: 10 mm cube", 0, "ascii");

  buffer.writeUInt32LE(faces.length, 80);

  let offset = 84;
  for (const face of faces) {
    const [a, b, c] = face.map((index) => corners[index]);
    const normal = faceNormal(a, b, c);
    for (const value of [...normal, ...a, ...b, ...c]) {
      buffer.writeFloatLE(value, offset);
      offset += FLOAT;
    }
    buffer.writeUInt16LE(0, offset);
    offset += 2;
  }

  return { name, mimeType: "model/stl", buffer };
}

/** Bytes that claim to be an STL but contain no triangle data. */
export function corruptStl({ name = "corrupt.stl" } = {}) {
  return {
    name,
    mimeType: "model/stl",
    buffer: Buffer.from(
      "solid broken\n  facet normal 0 0 0\n    outer loop\n",
      "ascii",
    ),
  };
}

/** A file whose extension the preview refuses before reading it. */
export function unsupportedFile({ name = "photo.png" } = {}) {
  return {
    name,
    mimeType: "image/png",
    // A 1x1 transparent PNG.
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
      "base64",
    ),
  };
}

/** A file over the preview's 8 MiB ceiling; the bytes are never parsed. */
export function oversizedStl({ name = "huge.stl" } = {}) {
  return {
    name,
    mimeType: "model/stl",
    buffer: Buffer.alloc(8 * 1024 * 1024 + 1, 0x20),
  };
}

function faceNormal(a, b, c) {
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const normal = [
    u[1] * v[2] - u[2] * v[1],
    u[2] * v[0] - u[0] * v[2],
    u[0] * v[1] - u[1] * v[0],
  ];
  const length = Math.hypot(...normal) || 1;
  return normal.map((value) => value / length);
}
