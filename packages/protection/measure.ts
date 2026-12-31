import { design, scale, triangles, vector, type Mesh, type Point, type Triangle } from "../analysis/geometry.ts";
import { indexedClearance } from "../analysis/indexed.ts";
import { unchanged } from "../analysis/packed.ts";
import { measureOpening } from "../manufacturing/opening.ts";
import { readMesh } from "../qualification/mesh.ts";
import type { Prepared } from "../sculpt/job.ts";
import { mirror, type Stroke } from "../sculpt/stroke.ts";
import { patch } from "./patch.ts";
import { ProtectionError, slabFaces, type PackedInterface, type ProtectionScope } from "./plan.ts";
import { anchorSeat, frame, resolve, separateExtents } from "./seat.ts";

export interface CheckedShell {
  mesh: Mesh;
  faces: Triangle[];
}

export interface RequiredPlan {
  plan: PackedInterface;
  retainedFaces: readonly number[];
  gauge: CheckedShell;
}

// Only omit triangles strictly behind the floor. Including every crossing
// triangle is essential: its interior can obstruct a bore with no vertex in it.
function slab(shell: CheckedShell, plan: PackedInterface, job: Prepared) {
  const seat = anchorSeat(plan.anchor)!;
  const { axis } = frame(seat);
  const origin = vector(seat.origin)[axis]!;
  const sign = BigInt(seat.inward[axis]!);
  const depth = plan.anchor.kind === "pocket" ? plan.anchor.depthMm : null;
  const end = depth === null ? 0n : vector([depth, 0, 0])[0];
  const records: Triangle[] = [];
  for (const face of shell.faces) {
    const heights = face.corners.map(p => (p[axis]! - origin) * sign);
    if (heights.some(h => h < 0n)) throw new ProtectionError("anchor");
    if (heights.every(h => h > end)) continue;
    if (records.length >= slabFaces) throw new ProtectionError("anchor");
    records.push(face);
  }
  // The seat and rest partition the slab. Reserve their combined worst
  // case before the small exact topology checks in resolve().
  const pairs = records.length * (records.length - 1) / 2;
  job.charge("projectedPairs", pairs);
  job.charge("candidatePairs", pairs);
  return { records, seat, depth, mesh: patch(shell.mesh, records) };
}

function resolvePatch(shell: CheckedShell, plan: PackedInterface, job: Prepared) {
  const { records, seat, depth, mesh } = slab(shell, plan, job);
  if (!records.length) throw new ProtectionError("anchor");
  const selected = resolve(mesh, seat, depth);
  if (!selected) throw new ProtectionError("anchor");
  const faces = selected.map(f => records[f.face]!).sort((a, b) => a.face - b.face);
  if (plan.anchor.kind === "seat") return { seat, faces, opening: null };
  const measured = measureOpening(mesh, plan.anchor);
  if (!measured) throw new ProtectionError("opening");
  const opening = { ...measured, limitingFace: records[measured.limitingFace]!.face };
  return { seat, faces, opening };
}

function sameRecord(a: Uint8Array, b: Uint8Array, id: number, indices: boolean) {
  const record = (bytes: Uint8Array) => {
    const count = indices ? new DataView(bytes.buffer, bytes.byteOffset).getUint32(0, true) : 0;
    const start = 8 + 12 * (count + id);
    return bytes.subarray(start, start + 12);
  };
  return unchanged(record(a), record(b));
}

function continuity(faces: Triangle[], ids: readonly number[], original: Uint8Array, current: Uint8Array) {
  if (faces.length !== ids.length) throw new ProtectionError("lineage");
  for (const [i, face] of faces.entries()) {
    if (face.face !== ids[i] || !sameRecord(original, current, face.face, true)) throw new ProtectionError("lineage");
    if (face.ids.some(id => !sameRecord(original, current, id, false))) throw new ProtectionError("lineage");
  }
}

// Conservative: the expanded segment box encloses the whole swept brush,
// including any ellipsoid. A possible contact refuses even under a full mask.
function sweep(faces: Triangle[], centres: readonly Point[], radius: bigint, job: Prepared) {
  let a = vector(centres[0]!);
  for (const point of centres) {
    const b = vector(point);
    const box = a.map((x, i) => {
      const y = b[i]!;
      return { min: (x < y ? x : y) - radius, max: (x > y ? x : y) + radius };
    });
    for (const face of faces) {
      job.charge("candidates");
      if (face.box.every(({ min, max }, i) => min <= box[i]!.max && max >= box[i]!.min)) {
        throw new ProtectionError("threat");
      }
    }
    a = b;
  }
}

function threat(faces: Triangle[], stroke: Stroke, job: Prepared) {
  const radius = BigInt(Math.ceil(stroke.radiusMm * scale));
  sweep(faces, stroke.centresMm, radius, job);
  if (stroke.symmetry === "mirror-x") sweep(faces, stroke.centresMm.map(mirror), radius, job);
}

function measure(
  shell: CheckedShell, entry: RequiredPlan, baseline: Uint8Array, bytes: Uint8Array, job: Prepared, checkThreat: boolean,
) {
  const { plan, gauge, retainedFaces } = entry;
  const { seat, faces, opening } = resolvePatch(shell, plan, job);
  continuity(faces, retainedFaces, baseline, bytes);
  const request = job.alternatives[0]!;
  if (checkThreat && "stroke" in request) threat(faces, request.stroke, job);
  if (!separateExtents(shell.mesh, seat, gauge.mesh)) throw new ProtectionError("clearance");
  // Index the entire shell; the closest surface need not be in the slab.
  const clearance = indexedClearance(
    { faces: gauge.faces, errorMm: 0 }, { faces: shell.faces, errorMm: 0 }, job.charge,
  );
  if (clearance.distanceMm - clearance.errorMm < plan.minClearanceMm) throw new ProtectionError("clearance");
  return { opening, clearance, faces: faces.map(f => f.face), deviationUpperMm: 0 };
}

export function measurements(
  shell: CheckedShell, plans: RequiredPlan[], baseline: Uint8Array, bytes: Uint8Array, job: Prepared, checkThreat = false,
) {
  return plans.map(entry => measure(shell, entry, baseline, bytes, job, checkThreat));
}

/** Only for the input and output independently inspected by the cold rebuild. */
export function decoded(bytes: Uint8Array, job: Prepared): CheckedShell {
  const mesh = { ...design, errorMm: 0, ...readMesh(bytes, job.limits.bytes) };
  return { mesh, faces: triangles(mesh, job.limits.faces) };
}

export function protectedSlots(scope: ProtectionScope, affected: number[]) {
  const changed = new Set(affected);
  for (const entry of scope.required) {
    if (entry.retainedFaces.some(id => changed.has(id))) throw new ProtectionError("lineage");
  }
}
