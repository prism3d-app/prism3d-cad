import {
  admitPackedSculpt, sculptLimits, type PackedEdit, type SculptJob,
} from "@prism3d/cad/sculpt";
import { checked, input, retained, same } from "./dense-brush.ts";
import { digest } from "./dense.ts";

const slot = 290; // side zero, strip between rings 144 and 145, one half-weight corner
// One fan per side uses exactly the 200-face growth allowance.
const slots = Array.from({ length: 100 }, (_, i) => slot + i * 998);
const split: PackedEdit = { ordinal: 1, faces: slots, detail: { kind: "subdivide", maxDeviationMm: 1e-5 } };

function adaptive(job: SculptJob): PackedEdit {
  const view = new DataView(job.source.bytes.buffer, job.source.bytes.byteOffset);
  const offset = 8 + 12 * (view.getUint32(0, true) + slot);
  const ids = [0, 4, 8].map(i => view.getUint32(offset + i, true));
  const axis = (j: number) => Math.fround(ids.reduce((sum, id) => sum + view.getFloat32(8 + 12 * id + j, true), 0) / 3);
  return {
    ordinal: 2, faces: slots, stroke: {
      centresMm: [[axis(0), axis(4), axis(8)]], symmetry: "none", falloff: "linear",
      radiusMm: 0.05, strength: 1, brush: { kind: "draw", direction: [1, 0, 0], heightMm: 0.001 },
      detail: { splitAboveMm2: 0.0001, maxDeviationMm: 1e-5 },
    },
  };
}

type Checked = Awaited<ReturnType<typeof checked>>;

async function candidate(source: SculptJob, result: Checked): Promise<SculptJob> {
  const output = result.candidate;
  if (!output?.mask) throw new Error("Missing topology result");
  for (const view of [output, output.mask]) {
    if (await digest(view.bytes as Uint8Array<ArrayBuffer>) !== view.sha256) throw new Error("Changed result");
  }
  return {
    ...source, generation: source.generation + 1,
    source: { bytes: output.bytes, sha256: output.sha256, errorMm: 0 },
    mask: { ...source.mask, ...output.mask, sourceSha256: output.sha256 },
  };
}

function verifyExterior(before: SculptJob, after: SculptJob) {
  const a = before.source.bytes, b = after.source.bytes;
  const offset = 8 + 12 * 49_902;
  if (b.length !== a.length + 36 * slots.length) throw new Error("Unexpected output size");
  verifyMask(before.mask.bytes, after.mask.bytes);
  const changed = new Set(slots);
  for (let i = 8; i < a.length; i++) {
    if (changed.has(Math.floor((i - offset) / 12))) continue;
    if (a[i] !== b[i < offset ? i : i + 12 * slots.length]) throw new Error("Changed exterior record");
  }
  const prior = new DataView(a.buffer, a.byteOffset + offset);
  const next = new DataView(b.buffer, b.byteOffset + offset + 12 * slots.length);
  slots.forEach((face, i) => verifySeam(prior, next, face, i));
}

function verifyMask(before: Uint8Array, after: Uint8Array) {
  if (after.length !== before.length + 4 * slots.length || !before.every((x, i) => x === after[i])) {
    throw new Error("Changed original mask");
  }
  const view = new DataView(after.buffer, after.byteOffset + before.length);
  for (let i = 0; i < slots.length; i++) {
    // The half-weight corner on the seam belongs to the first and last fan.
    const expected = i === 0 || i === slots.length - 1 ? Math.fround(1 / 6) : 0;
    if (view.getFloat32(4 * i, true) !== expected) throw new Error("Wrong centre weight");
  }
}

function verifySeam(prior: DataView, next: DataView, parent: number, index: number) {
  const id = (i: number) => prior.getUint32(12 * parent + i, true);
  const read = (face: number) => [0, 4, 8].map(i => next.getUint32(12 * face + i, true));
  const rim = [read(parent), read(99_800 + index * 2), read(99_801 + index * 2)];
  const centre = 49_902 + index;
  const expected = [[id(0), id(4), centre], [id(4), id(8), centre], [id(8), id(0), centre]];
  if (!same(rim, expected)) throw new Error("Broken seam");
}

export async function detail() {
  const full = await input();
  const verifyFull = retained(full);
  const refused = admitPackedSculpt({ ...full, alternatives: [split] }, sculptLimits);
  await verifyFull();
  const source = await input(499);
  const verifyUndo = retained(source);
  const request = adaptive(source);
  const preview = await checked({ ...source, invocation: "refine", alternatives: [split, request] });
  const start = performance.now();
  const cold = await checked({ ...source, invocation: "rebuild", mode: "rebuild", alternatives: [request] });
  if (!same(preview.patches[1], cold.patches[0])) throw new Error("Adaptive rebuild disagreement");
  const refined = await candidate(source, cold);
  verifyExterior(source, refined);
  cold.evidence.elapsedMs = performance.now() - start;
  const remove: PackedEdit = {
    ordinal: 3, faces: slots,
    detail: { kind: "simplify", centres: slots.map((_, i) => 49_902 + i), maxDeviationMm: 0.002 },
  };
  const local = await checked({ ...refined, invocation: "simplify", alternatives: [remove] });
  const restoreStart = performance.now();
  const inverse = await checked({ ...refined, invocation: "restore", mode: "rebuild", alternatives: [remove] });
  if (!same(local.patches[0], inverse.patches[0])) throw new Error("Simplification disagreement");
  const restored = await candidate(refined, inverse);
  if (restored.source.sha256 !== source.source.sha256 || restored.mask.sha256 !== source.mask.sha256) {
    throw new Error("Lost exterior or mask");
  }
  inverse.evidence.elapsedMs = performance.now() - restoreStart;
  return {
    ...await verifyUndo(), refused, refined: refined.source.sha256, refinedMask: refined.mask.sha256, split: preview.patches[0],
    adaptive: preview.patches[1], restored: inverse.patches[0], runs: [preview, cold, local, inverse].map(r => r.evidence),
  };
}
