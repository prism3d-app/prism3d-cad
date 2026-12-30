import { decodeMesh, inspectMesh } from "../analysis/index.ts";
import { booleanAdapter, runBoolean, type BooleanRequest, type MeshDomain } from "./boolean";
import type { Pins, Reply } from "./protocol";

export { meshFormat, type BooleanRequest } from "./boolean";

const prisms: MeshDomain = {
  placementErrorMm: 1e-6,
  accepts(source) {
    if (source.space === "design") return true;
    const m = source.transform;
    // Exact quarter-turns about Z and bounded grid translations only.
    return m[10] === 1 && m.every((x, i) =>
      i % 4 === 3 ? Math.abs(x) <= 256 && Number.isInteger(x * 4096) : [-1, 0, 1].includes(x));
  },
  check(bytes, output) {
    const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (!output && (header.getUint32(0, true) > 128 || header.getUint32(4, true) > 252)) return "limit";
    try {
      const mesh = decodeMesh(bytes, 0);
      if (inspectMesh(mesh).volumeMm3 !== null) return;
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
    }
    return output ? "failed" : "invalid-mesh";
  },
};

/** A host-supplied Clipper2 worker, never an implicit substitute for Manifold. */
export function clipper2Adapter(pins: Pins, createWorker: () => Worker) {
  return booleanAdapter(pins, createWorker, prisms);
}

export async function runClipper2(request: BooleanRequest, approved: Blob): Promise<Reply> {
  if (!request.recipe.inputs.every(prisms.accepts)) {
    return { id: request.id, recipeSha256: request.recipeSha256, ok: false, reason: "unsupported" };
  }
  return runBoolean(request, approved, prisms);
}
