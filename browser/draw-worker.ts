import { admitPackedSculpt, sculptLimits, type SculptJob } from "@prism3d/cad/sculpt";
import { digest } from "./dense.ts";
import { coefficients, type Mode } from "./draw-basis.ts";

// Test-only display preparation. The fixture has exactly one draw slot per
// source vertex. No source points, replacements or topology in the reply.
function basis({ source, mask }: SculptJob, vertices: number, faces: number, selection: readonly number[], mode: Mode) {
  const weights = new Float32Array(mask.bytes.buffer, mask.bytes.byteOffset, vertices);
  for (const value of weights) {
    if (!(value >= 0 && value <= 1)) throw Error("Invalid mask");
  }
  const selected = new Set(selection);
  const indices = new Uint32Array(source.bytes.buffer, source.bytes.byteOffset + 8 + 12 * vertices);
  // A vertex is movable only if its entire incident star is selected.
  // Every source vertex is referenced on the inspected closed surface.
  for (let face = 0; face < faces; face++) {
    if (selected.has(face)) continue;
    for (let j = 0; j < 3; j++) weights[indices[3 * face + j]!] = 1;
  }
  for (let i = 0; i < vertices; i++) weights[i] = 1 - weights[i]!;
  const points = new Float32Array(source.bytes.buffer, source.bytes.byteOffset + 8, 3 * vertices);
  return { weights, vectors: coefficients(mode, points, indices, selection, weights) };
}

function drawSelection(job: SculptJob) {
  const request = job.alternatives[0];
  if (job.alternatives.length !== 1 || !request || !("stroke" in request)
    || request.stroke.brush.kind === "stamp" || request.stroke.detail !== null) throw Error("Invalid display job");
  return { faces: request.faces, mode: request.stroke.brush.kind, symmetry: request.stroke.symmetry };
}

self.onmessage = async ({ data }: MessageEvent<SculptJob>) => {
  try {
    const start = performance.now();
    const admitted = admitPackedSculpt(data, { ...sculptLimits, maxMoveMm: 0.1 });
    if (!admitted.ok) throw Error(admitted.reason);
    const selection = drawSelection(data);
    // Recheck both private transfers against the already inspected revision.
    for (const item of [data.source, data.mask]) {
      if (await digest(item.bytes as Uint8Array<ArrayBuffer>) !== item.sha256) throw Error("Stale Draw input");
    }
    const { weights, vectors } = basis(data, admitted.work.vertices, admitted.work.faces, selection.faces, selection.mode);
    const workerMs = performance.now() - start;
    const transfer = vectors ? [weights.buffer, vectors.buffer] : [weights.buffer];
    self.postMessage({
      invocation: data.invocation, mode: selection.mode, symmetry: selection.symmetry, weights, vectors, workerMs,
    }, { transfer });
  } catch {
    self.postMessage({ refused: true });
  }
};
