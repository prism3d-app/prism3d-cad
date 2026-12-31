import type { Point } from "@prism3d/cad/analysis";
import {
  admitPackedSculpt, sculptLimits, type Brush, type PackedSculptResult, type SculptJob, type StrokeRequest,
} from "@prism3d/cad/sculpt";
import { digest, dispatch } from "./dense.ts";
import { loft } from "./dense-fixtures.ts";

const tip = 2 + 145 * 100;
const opposite = tip + 50;
const fixed = tip + 100;
const limits = { ...sculptLimits, maxMoveMm: 0.1 };

function requests(bytes: Uint8Array<ArrayBuffer>): StrokeRequest[] {
  const points = new Float32Array(bytes.buffer, 8, 3 * 50_002);
  const indices = new Uint32Array(bytes.buffer, 8 + points.byteLength);
  const stars = new Set([tip, fixed, opposite, tip - 100]);
  const faces: number[] = [];
  for (let i = 0; i < indices.length; i += 3) {
    if (indices.subarray(i, i + 3).some(id => stars.has(id))) faces.push(i / 3);
  }
  const x = points[tip * 3]!, z = points[tip * 3 + 2]!;
  const stamp = (depthMm: number): Brush => ({
    kind: "stamp", normal: [1, 0, 0], tangent: [0, 0, 1], depthMm, minorRadiusMm: 0.12,
  });
  const brushes: Brush[] = [
    { kind: "draw", heightMm: 0.02, direction: [0, 0, 1] }, { kind: "grab", deltaMm: [0, 0.01, 0] },
    { kind: "inflate", distanceMm: 0.01 }, { kind: "deflate", distanceMm: 0.01 }, { kind: "smooth" },
    { kind: "flatten", normal: [1, 0, 0] }, stamp(0.01), stamp(-0.01),
  ];
  return brushes.map((brush, ordinal) => {
    // The direct and mirrored dabs overlap exactly at the masked tip.
    const centresMm: Point[] = [[brush.kind === "flatten" ? x + 0.01 : x, 0, z]];
    if (!ordinal) centresMm.push([-x, 0, z], [-points[opposite * 3]!, 0, z]);
    return { ordinal, faces, stroke: {
      brush, centresMm, symmetry: ordinal ? "none" : "mirror-x", radiusMm: 0.15,
      strength: 1, falloff: "linear", detail: null,
    } };
  });
}

export async function input(rings = 500, shiftX = 0): Promise<SculptJob> {
  const { bytes } = loft(true, undefined, rings);
  if (shiftX) {
    const points = new Float32Array(bytes.buffer, 8, 3 * (2 + 100 * rings));
    for (let i = 0; i < points.length; i += 3) points[i]! += shiftX;
  }
  const sha256 = await digest(bytes);
  const weights = new Float32Array(2 + 100 * rings);
  weights[tip] = 0.5;
  weights[fixed] = 1;
  const mask = new Uint8Array(weights.buffer);
  return {
    version: "sculpt.v1", space: "design", units: "mm", invocation: "preview", body: "figure", generation: 4,
    source: { bytes, errorMm: 0, sha256 },
    mask: { format: "mask.f32le.v1", sourceSha256: sha256, bytes: mask, sha256: await digest(mask) },
    alternatives: rings === 500 ? requests(bytes) : [], mode: "preview",
  };
}

async function invoke(job: SculptJob, interrupt = false) {
  const start = performance.now();
  if (!admitPackedSculpt(job, limits).ok) throw new Error("Brush preflight failed");
  const copyStart = performance.now();
  const source = { ...job.source, bytes: job.source.bytes.slice() };
  const mask = { ...job.mask, bytes: job.mask.bytes.slice() };
  const copyMs = performance.now() - copyStart;
  const sculpt = { ...job, source, mask };
  const buffers = [source.bytes.buffer, mask.bytes.buffer];
  const sent = performance.now();
  const response = await dispatch<PackedSculptResult>({ sculpt, limits }, buffers, interrupt, 90_000);
  const dispatchMs = performance.now() - sent;
  for (const item of [job.source, job.mask]) {
    if (await digest(item.bytes as Uint8Array<ArrayBuffer>) !== item.sha256) throw new Error("Changed sculpt input");
  }
  return { response, copyMs, dispatchMs, elapsedMs: performance.now() - start };
}

// JSON member order is not part of the SDK contract. Arrays (including
// dab order, face IDs and ordinal order) must match exactly.
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  return sameMembers(a as Record<string, unknown>, b as Record<string, unknown>);
}

function sameMembers(a: Record<string, unknown>, b: Record<string, unknown>) {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && same(a[key], b[key]));
}

export async function checked(job: SculptJob) {
  const start = performance.now();
  const { response, dispatchMs, copyMs } = await invoke(job);
  if (response === "cancelled" || !response.result.ok) throw new Error(JSON.stringify(response));
  const { result, inspectionMs, replyBytes } = response;
  const { binding, patches, work } = result;
  const { source, mask, alternatives, ...identity } = job;
  const expected = {
    ...identity, sourceSha256: source.sha256, maskSha256: mask.sha256, maskFormat: mask.format, maxMoveMm: limits.maxMoveMm,
  };
  if (!same(binding, expected)) throw new Error("Stale reply");
  if (!same(patches.map(p => p.request), alternatives)) throw new Error("Wrong operation");
  const elapsedMs = performance.now() - start;
  const transferMs = dispatchMs - inspectionMs;
  const sentBytes = source.bytes.byteLength + mask.bytes.byteLength;
  return {
    patches, candidate: result.candidate,
    evidence: { elapsedMs, copyMs, transferMs, inspectionMs, sentBytes, replyBytes, work, ...result.timing },
  };
}

type Checked = Awaited<ReturnType<typeof checked>>;

export function retained(job: SculptJob) {
  // Keep a separate prior revision alive through cancellation and recovery.
  const mesh = job.source.bytes.slice(), mask = job.mask.bytes.slice();
  return async () => {
    if (await digest(mesh) !== job.source.sha256 || await digest(mask) !== job.mask.sha256) {
      throw new Error("Lost retained undo inputs");
    }
    return { source: job.source.sha256, mask: job.mask.sha256, undoBytes: mesh.length + mask.length };
  };
}

export async function checkBytes(job: SculptJob, cold: Checked) {
  const candidate = cold.candidate;
  if (!candidate) throw new Error("Missing cold geometry");
  const expected = job.source.bytes.slice();
  const view = new DataView(expected.buffer);
  for (const { point, vertex } of cold.patches[0]!.positions) {
    point.forEach((x, i) => {
      const offset = 8 + 12 * vertex + 4 * i;
      if (view.getFloat32(offset, true) !== x) view.setFloat32(offset, x, true);
    });
  }
  if (!expected.every((x, i) => candidate.bytes[i] === x) || candidate.bytes.length !== expected.length ||
    await digest(expected) !== candidate.sha256) throw new Error("Unexplained exterior change");
  return candidate.sha256;
}

export async function brushes(single = false) {
  const job = await input();
  const verifyUndo = retained(job);
  const cancelled = await invoke({ ...job, invocation: "cancel" }, true);
  if (cancelled.response !== "cancelled") throw new Error("Did not stop worker");
  const recovery = performance.now();
  const refusal = admitPackedSculpt(job, { ...limits, alternatives: 7 });
  const alternatives = single ? [job.alternatives[0]!] : job.alternatives;
  const { patches, evidence } = await checked({ ...job, alternatives });
  const recoveryMs = performance.now() - recovery;
  const coldStart = performance.now();
  const cold = await checked({ ...job, invocation: "cold", mode: "rebuild", alternatives: [job.alternatives[0]!] });
  if (!same(patches[0], cold.patches[0])) throw new Error("Cold disagreement");
  const sha256 = await checkBytes(job, cold);
  cold.evidence.elapsedMs = performance.now() - coldStart;
  const points = new Float32Array(job.source.bytes.buffer, 8, 3 * 50_002);
  const changes = patches.map(patch => {
    if (patch.positions.some(p => p.vertex === fixed)) throw new Error("Moved masked vertex");
    const point = patch.positions.find(p => p.vertex === tip)!.point;
    return point.map((x, i) => x - points[3 * tip + i]!);
  });
  const mirrored = patches[0]!.positions.find(p => p.vertex === opposite)!;
  const moved = patches[0]!.positions.map(p => p.vertex);
  const indices = new Uint32Array(points.buffer, points.byteOffset + points.byteLength);
  const affectedFaces = [];
  for (let i = 0; i < indices.length; i += 3) {
    if (indices.subarray(i, i + 3).some(id => moved.includes(id))) affectedFaces.push(i / 3);
  }
  if (!same(affectedFaces, patches[0]!.affectedFaces)) throw new Error("Incomplete changed-face set");
  return {
    ...await verifyUndo(), cancelMs: cancelled.elapsedMs, recoveryMs, refusal, evidence, cold: cold.evidence, changes,
    affectedFaces, moved,
    mirroredZ: mirrored.point[2] - points[3 * opposite + 2]!, sha256,
  };
}

/** Separate cgroup per trial so the full rebuild has its own high-water mark. */
export async function coldBrush(invocation: string) {
  const job = await input();
  const cold = await checked({ ...job, invocation, mode: "rebuild", alternatives: [job.alternatives[0]!] });
  const sha256 = await checkBytes(job, cold);
  return { ...cold.evidence, sha256 };
}
