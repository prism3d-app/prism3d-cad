import { dot, sub, vector, type Mesh, type Point } from "../analysis/geometry.ts";
import { refineRegion } from "../polygon/detail.ts";
import { checkBudget, corners, Region, surface } from "../polygon/region.ts";
import { result, type EditResult } from "../polygon/result.ts";
import { displace } from "./displace.ts";
import { checkedStroke, SculptError, type Stroke } from "./stroke.ts";

export { SculptError, type Brush, type Stroke } from "./stroke.ts";
export {
  admitPackedSculpt, sculptLimits, type PackedSculptLimits, type SculptJob, type StrokeRequest, type PackedEdit, type FanEdit,
} from "./job.ts";
export { sculptPackedMesh, type PackedSculptResult } from "./packed.ts";

export interface SculptBudget {
  maxFaces: number;
  maxMoveMm: number;
}

export interface SculptResult extends EditResult {
  mask: readonly number[];
  regionFaces: readonly number[];
  moved: number[];
  refinementUpperMm: number;
}

function checked<T>(code: SculptError["code"], read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof SculptError) throw error;
    if (error instanceof RangeError) throw new SculptError(code);
    throw error;
  }
}

function maskWeights(mesh: Mesh, mask: readonly number[]) {
  if (!Array.isArray(mask) || mask.length !== mesh.points.length) throw new SculptError("mask");
  for (const w of mask) {
    if (!Number.isFinite(w) || w < 0 || w > 1) throw new SculptError("mask");
  }
  return [...mask];
}

function prepare(mesh: Mesh, region: Region, weights: number[], detail: Stroke["detail"], maxFaces: number) {
  const active = new Set(region.faces);
  if (!detail) return { mesh, active, refinementUpperMm: 0 };
  const split = refineRegion(mesh, region,
    { kind: "adaptive", splitAboveMm2: detail.splitAboveMm2 },
    { maxFaces, maxDeviationMm: detail.maxDeviationMm });
  for (const face of split.affected.before) {
    const ids = corners(mesh, face);
    // Adaptive subdivision keeps all originals and appends one centroid
    // per split in source face order. Reject missing or changed lineage.
    const centre = split.mesh.indices[3 * face + 2];
    if (centre !== weights.length) throw new SculptError("mask");
    weights.push(ids.reduce((sum, i) => sum + weights[i]!, 0) / 3);
  }
  if (weights.length !== split.mesh.points.length) throw new SculptError("mask");
  for (const face of split.affected.after) active.add(face);
  return { mesh: split.mesh, active, faces: split.remap.faces, refinementUpperMm: split.deviationUpperMm };
}

function movedVertices(mesh: Mesh, points: Point[], limit: bigint) {
  const moved: number[] = [];
  points.forEach((point, i) => {
    const delta = sub(vector(point), vector(mesh.points[i]!));
    const squared = dot(delta, delta);
    if (squared > limit * limit) throw new SculptError("budget");
    if (squared) moved.push(i);
  });
  if (!moved.length) throw new SculptError("empty");
  return moved;
}

/** Compute one disposable preview. The caller decides whether to adopt it. */
export function sculpt(
  mesh: Mesh, region: Region, mask: readonly number[], stroke: Stroke, budget: SculptBudget,
): SculptResult {
  checked("selection", () => Region.check(mesh, region));
  if (!region.faces.length) throw new SculptError("selection");
  const { maxFaces, maxMoveMm } = budget;
  const limit = checked("budget", () => {
    checkBudget(mesh.indices.length / 3, maxFaces);
    return vector([maxMoveMm, 0, 0])[0];
  });
  if (limit <= 0n) throw new SculptError("budget");
  const weights = maskWeights(mesh, mask);
  const request = checked("stroke", () => checkedStroke(stroke));
  const input = checked("budget", () => prepare(mesh, region, weights, request.detail, maxFaces));
  const points = displace(input.mesh, input.active, weights, request);
  const moved = checked("surface", () => movedVertices(input.mesh, points, limit));
  const output = checked("surface", () => surface(points, input.mesh.indices));
  return {
    ...result(mesh, output, input.faces), mask: Object.freeze(weights), moved,
    regionFaces: Object.freeze([...input.active]),
    refinementUpperMm: input.refinementUpperMm,
  };
}
