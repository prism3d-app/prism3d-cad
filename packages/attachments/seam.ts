import { design, encodeMesh, maxFaces, maxMeshBytes, triangles, vector, type Mesh, type Point } from "../analysis/geometry.ts";
import { admitInspection, inspectAdmitted, inspectionLimits, type InspectionLimits } from "../analysis/packed.ts";
import { readMesh } from "../qualification/mesh.ts";
import { frame, solid, type Axis } from "./seat.ts";

/** Ordered as the outward boundary of the temporary top of the foot.
 * The caller binds these landmarks to the source revision, not to engine IDs. */
export interface Seam extends Axis {
  readonly ring: readonly Point[];
}

function shell(bytes: Uint8Array, limits: InspectionLimits) {
  const admission = admitInspection(bytes, bytes.byteLength, limits);
  if (!admission.ok) throw new RangeError(admission.reason);
  const mesh = { ...design, errorMm: 0, ...readMesh(bytes, limits.bytes) };
  const faces = triangles(mesh, limits.faces);
  const check = inspectAdmitted(faces, 0, limits, admission);
  if (!check.ok || check.report.volumeMm3 === null) throw new RangeError("Invalid complete shell");
  return { mesh, volumeMm3: check.report.volumeMm3, work: check.work };
}

// Every vertex on the plane must be one of the authored corners, exactly
// once. A second loop or a new point along a straight edge is not a match.
function locate(mesh: Mesh, seam: Seam) {
  const { height } = frame(seam);
  const { ring } = seam;
  const remaining = new Map(ring.map((point, i) => [String(point), i]));
  const corners = new Map<number, number>();
  const heights = mesh.points.map(height);
  heights.forEach((h, id) => {
    if (h !== 0) return;
    const key = String(mesh.points[id]);
    const slot = remaining.get(key);
    if (slot === undefined) throw new RangeError("Unexpected seam vertex");
    corners.set(id, slot);
    remaining.delete(key);
  });
  if (corners.size !== ring.length) throw new RangeError("Missing seam vertex");
  return { corners, heights };
}

// Number the seam first on both sides. This makes the capped operand
// independent of how many vertices are present in the remote detail.
function side(ring: readonly Point[], corners: Map<number, number>, direction: 1 | -1) {
  const ids = new Map(corners);
  const points = ring.map(p => [...p] as Point), indices: number[] = [];
  const edges = new Set<number>();
  function append(mesh: Mesh, face: readonly number[]) {
    for (const [i, id] of face.entries()) {
      const a = corners.get(id), b = corners.get(face[(i + 1) % 3]!);
      if (a !== undefined && b !== undefined) {
        if ((a + direction + ring.length) % ring.length !== b || edges.has(a)) {
          throw new RangeError("Wrong seam incidence");
        }
        edges.add(a);
      }
      if (!ids.has(id)) ids.set(id, points.push(mesh.points[id]!) - 1);
      indices.push(ids.get(id)!);
    }
  }
  function finish(): Mesh {
    if (edges.size !== ring.length) throw new RangeError("Incomplete seam");
    return { ...design, errorMm: 0, points, indices };
  }
  return { append, finish };
}

// A linear triangle stays in a closed half-space iff all three corners do.
function region(face: readonly number[], heights: number[], capped: boolean) {
  const above = face.some(id => heights[id]! > 0);
  const below = face.some(id => heights[id]! < 0);
  if (above && (below || capped)) throw new RangeError("Crossed seam");
  return above ? "detail" : below ? "foot" : "closure";
}

function partition(mesh: Mesh, seam: Seam, capped: boolean) {
  const { corners, heights } = locate(mesh, seam);
  const upper = side(seam.ring, corners, 1), lower = side(seam.ring, corners, -1);
  let closure = 0;
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const face = mesh.indices.slice(i, i + 3);
    switch (region(face, heights, capped)) {
      case "detail": upper.append(mesh, face); break;
      case "foot": lower.append(mesh, face); break;
      case "closure": closure++; break;
    }
  }
  // The checked lower solid may retriangulate the lid, but without extra
  // planar vertices a disk on the same rim has exactly n - 2 triangles.
  if (closure !== (capped ? seam.ring.length - 2 : 0)) throw new RangeError("Unexpected seam closure");
  return { lower: lower.finish(), upper: capped ? null : upper.finish() };
}

function snapshot({ name, origin, direction, ring }: Seam): Seam {
  if (!Array.isArray(ring) || ring.length < 3 || ring.length > 128) throw new RangeError("Invalid seam size");
  const { height } = frame({ name, origin, direction });
  const points = Array.from(ring, (p: Point): Point => {
    vector(p);
    if (height(p) !== 0) throw new RangeError("Nonplanar seam");
    return [...p];
  });
  return { name, origin: [...origin], direction: [...direction], ring: points };
}

/** On verified, already placed float32 input. Inspect before deriving the
 * operand: a crossing or disconnected detail must not disappear in a cut. */
export function separateFoot(bytes: Uint8Array, request: Seam, limits: InspectionLimits = inspectionLimits) {
  const seam = snapshot(request);
  const source = shell(bytes, limits);
  const { lower, upper } = partition(source.mesh, seam, false);
  const indices = [...lower.indices];
  for (let i = 2; i < seam.ring.length; i++) indices.push(0, i - 1, i);
  const foot = solid({ ...lower, indices }, maxFaces);
  const remaining = { ...limits, projectedPairs: limits.projectedPairs - source.work.projectedPairs,
    candidatePairs: limits.candidatePairs - source.work.candidatePairs };
  const restore = (stored: Uint8Array) => restoreDetail(stored, upper!, seam, remaining);
  return { foot, restore, volumeMm3: source.volumeMm3, work: source.work };
}

/** Only for the independently verified local result, after float32 storage.
 * Discard the temporary disk and share only the two proven copies of the rim. */
function restoreDetail(stored: Uint8Array, detail: Mesh, seam: Seam, limits: InspectionLimits) {
  const local = { ...design, errorMm: 0, ...readMesh(stored, maxMeshBytes) };
  const { lower } = partition(solid(local, maxFaces), seam, true);
  const n = seam.ring.length;
  const points = [...detail.points, ...lower.points.slice(n)];
  const indices = [...detail.indices];
  for (const id of lower.indices) indices.push(id < n ? id : id + detail.points.length - n);
  const bytes = encodeMesh(points, indices);
  const { volumeMm3, work } = shell(bytes, limits);
  return { bytes, volumeMm3, work };
}
