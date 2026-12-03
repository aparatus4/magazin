import { Box3, type BufferGeometry, type Object3D } from "three";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { ThreeMFLoader } from "three/addons/loaders/3MFLoader.js";

import {
  QUOTE_PREVIEW_MAX_TRIANGLES,
  type PreviewBounds,
  type PreviewErrorCode,
  type QuoteMeshExtension,
} from "../../lib/quote/preview";

/**
 * The preview worker (PLAN.md §9.7 item 2572).
 *
 * Parsing runs here, never on the main thread, and the main thread only ever
 * receives one flat float array: no scene graph, no materials, no URLs. There
 * is no `MTLLoader` and no texture loader, `OBJLoader.parse` is called directly
 * (so `mtllib` names are never resolved), and the 3MF package is read from the
 * bytes in hand. Nothing in this file can reach the network.
 *
 * The worker is terminated by the main thread after `QUOTE_PREVIEW_TIMEOUT_MS`,
 * so a pathological file cannot hold a tab: the timeout, not this code, is the
 * guarantee.
 */

type PreviewRequest = {
  id: number;
  extension: QuoteMeshExtension;
  buffer: ArrayBuffer;
};

type PreviewResponse =
  | {
      type: "geometry";
      id: number;
      positions: Float32Array;
      triangleCount: number;
      bounds: PreviewBounds;
    }
  | { type: "error"; id: number; code: PreviewErrorCode };

/** The slice of `DedicatedWorkerGlobalScope` this file uses, without lib churn. */
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<PreviewRequest>) => void) | null;
  postMessage: (message: PreviewResponse, transfer?: Transferable[]) => void;
};

const fail = (id: number, code: PreviewErrorCode): void => {
  scope.postMessage({ type: "error", id, code });
};

/**
 * A binary STL carries its triangle count in the header, so an impossible file
 * is refused before the loader allocates anything (item 2591's rule). An ASCII
 * STL has no header, so its facet keywords are counted first; the count only
 * guards the allocation — the loader still decides whether the file is valid.
 */
function guardStl(buffer: ArrayBuffer): void {
  if (buffer.byteLength < 84) return;

  const count = new DataView(buffer).getUint32(80, true);
  if (buffer.byteLength === 84 + 50 * count) {
    if (count > QUOTE_PREVIEW_MAX_TRIANGLES) throw new Error("E_COMPLEXITY");
    return;
  }

  // Not the binary layout: scan the text without holding a second copy.
  const text = new TextDecoder("utf-8", { fatal: false }).decode(new Uint8Array(buffer));
  let facets = 0;
  let index = text.indexOf("facet");
  while (index !== -1) {
    facets += 1;
    if (facets > QUOTE_PREVIEW_MAX_TRIANGLES) throw new Error("E_COMPLEXITY");
    index = text.indexOf("facet", index + 5);
  }
}

/** One geometry as non-indexed triangle soup, with its world transform applied. */
function flatten(geometry: BufferGeometry, matrixWorld?: { elements: ArrayLike<number> }): Float32Array | null {
  const flat = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  if (matrixWorld) flat.applyMatrix4(matrixWorld as never);

  const attribute = flat.getAttribute("position");
  if (!attribute) return null;

  const values = new Float32Array(attribute.count * 3);
  for (let index = 0; index < attribute.count; index += 1) {
    values[index * 3] = attribute.getX(index);
    values[index * 3 + 1] = attribute.getY(index);
    values[index * 3 + 2] = attribute.getZ(index);
  }
  return values.length > 0 ? values : null;
}

/** Every mesh under one object tree, concatenated; null when there is none. */
function positionsOf(root: Object3D): Float32Array | null {
  const chunks: Float32Array[] = [];
  let length = 0;

  root.updateMatrixWorld(true);
  root.traverse((child) => {
    const mesh = child as { isMesh?: boolean; geometry?: BufferGeometry; matrixWorld?: { elements: ArrayLike<number> } };
    if (!mesh.isMesh || !mesh.geometry) return;
    const values = flatten(mesh.geometry, mesh.matrixWorld);
    if (!values) return;
    chunks.push(values);
    length += values.length;
  });

  return concat(chunks, length);
}

function concat(chunks: Float32Array[], length: number): Float32Array | null {
  if (length === 0) return null;
  const positions = new Float32Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    positions.set(chunk, offset);
    offset += chunk.length;
  }
  return positions;
}

function parse(request: PreviewRequest): Float32Array {
  const { extension, buffer } = request;

  if (extension === "stl") {
    guardStl(buffer);
    const geometry = new STLLoader().parse(buffer) as BufferGeometry;
    const positions = flatten(geometry);
    if (!positions) throw new Error("E_EMPTY");
    return positions;
  }

  if (extension === "obj") {
    const text = new TextDecoder("utf-8", { fatal: false }).decode(new Uint8Array(buffer));
    const positions = positionsOf(new OBJLoader().parse(text));
    if (!positions) throw new Error("E_EMPTY");
    return positions;
  }

  const positions = positionsOf(new ThreeMFLoader().parse(buffer));
  if (!positions) throw new Error("E_EMPTY");
  return positions;
}

scope.onmessage = (event) => {
  const request = event.data;
  if (
    typeof request !== "object" ||
    request === null ||
    !Number.isInteger(request.id) ||
    (request.extension !== "stl" && request.extension !== "obj" && request.extension !== "3mf") ||
    !(request.buffer instanceof ArrayBuffer)
  ) {
    return;
  }

  try {
    const positions = parse(request);
    if (positions.length === 0 || positions.length % 9 !== 0) {
      fail(request.id, "empty");
      return;
    }

    const triangleCount = positions.length / 9;
    if (triangleCount > QUOTE_PREVIEW_MAX_TRIANGLES) {
      fail(request.id, "too_complex");
      return;
    }

    const box = new Box3().setFromArray(positions);
    const axes = [box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z];
    if (box.isEmpty() || !axes.every(Number.isFinite)) {
      fail(request.id, "parse_failed");
      return;
    }

    const bounds: PreviewBounds = {
      x: Math.max(0, box.max.x - box.min.x),
      y: Math.max(0, box.max.y - box.min.y),
      z: Math.max(0, box.max.z - box.min.z),
    };
    if (Math.max(bounds.x, bounds.y, bounds.z) <= 0) {
      fail(request.id, "empty");
      return;
    }

    scope.postMessage({ type: "geometry", id: request.id, positions, triangleCount, bounds }, [
      positions.buffer,
    ]);
  } catch (error) {
    if (error instanceof Error && error.message === "E_COMPLEXITY") {
      fail(request.id, "too_complex");
      return;
    }
    if (error instanceof Error && error.message === "E_EMPTY") {
      fail(request.id, "empty");
      return;
    }
    fail(request.id, "parse_failed");
  }
};
