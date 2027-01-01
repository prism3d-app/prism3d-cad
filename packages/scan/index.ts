import { inspectMesh } from "../analysis/inspect.ts";
import { design, maxFaces, type Mesh, type Point } from "../analysis/geometry.ts";
import { identifier } from "../evaluation/protocol.ts";
import { finite, position, register, type HandlePlan, type Observation, type Sample } from "./registration";

export type { HandlePlan, Observation, Sample };
export { fitMount, type MountSelection, type Witness } from "./fit";
export { fitMeasuredMount, maxMountWitnesses, type MeasuredMountSelection, type MeasuredDatum, type WitnessRef } from "./measured-mount.ts";
export { replaceMeasuredMount, type MountReplacement } from "./mount-replacement.ts";

type Reason = "budget" | "invalid-input" | "alignment" | "overlap" | "noise" | "thin" | "hole" | "invalid-surface";
function refuse(reason: Reason, cells: number[] = [], observation?: string) {
  return { ok: false, reason, cells, observation } as const;
}

function validate(plan: HandlePlan) {
  const { lengthMm, calibrationMm, rings, sectors, toleranceMm, minimumRadiusMm } = plan;
  if (!validGrid(plan)) return false;
  if (![lengthMm, calibrationMm, toleranceMm, minimumRadiusMm].every(finite)) return false;
  // Calibration and neighbouring bins must be distinguishable.
  return toleranceMm < Math.min(calibrationMm / 2, lengthMm / (2 * (rings - 1)),
    minimumRadiusMm * Math.sin(Math.PI / sectors));
}

function validGrid({ capEnds, rings, sectors, maxSamples, maxFaces }: HandlePlan) {
  return capEnds === true && [rings, sectors, maxSamples, maxFaces].every(Number.isSafeInteger)
    && rings >= 3 && sectors >= 4 && maxSamples >= 1 && maxFaces >= 1;
}

function admit(plan: HandlePlan, scans: readonly Observation[]) {
  if (!validate(plan) || scans.length < 1) return refuse("invalid-input");
  if (scans.length > 8 || 2 * plan.rings * plan.sectors > Math.min(plan.maxFaces, maxFaces)) return refuse("budget");
  if (!validFill(plan)) return refuse("invalid-input");
  return admitSamples(scans, plan.maxSamples);
}

function admitSamples(scans: readonly Observation[], maxSamples: number) {
  const ids = new Set<string>();
  let remaining = Math.min(8192, maxSamples);
  for (const { id, data } of scans) {
    if (!identifier(id) || ids.has(id)) return refuse("invalid-input");
    ids.add(id);
    remaining -= "points" in data ? data.points.length : data.length;
    if (remaining < 0) return refuse("budget", [], id);
  }
  return undefined;
}

function validFill({ fill, rings, sectors }: HandlePlan) {
  if (!Array.isArray(fill) || fill.length > rings * sectors) return false;
  return new Set(fill).size === fill.length
    && fill.every(i => Number.isInteger(i) && i >= sectors && i < (rings - 1) * sectors);
}

function consensus(samples: Sample[], tolerance: number) {
  const aligned = samples.filter(s => s.offsetMm <= tolerance);
  if (!aligned.length) return [];
  const radii = aligned.map(s => s.radius).sort((a, b) => a - b);
  const middle = radii[Math.floor(radii.length / 2)]!;
  const inliers = aligned.filter(s => Math.abs(s.radius - middle) <= tolerance);
  return inliers.length > aligned.length / 2 ? inliers : [];
}

function combine(plan: HandlePlan, scans: readonly Observation[]) {
  const cells: Sample[][] = Array.from({ length: plan.rings * plan.sectors }, () => []);
  const residuals = [];
  for (const scan of scans) {
    const { samples, id, residualMm, ...calibration } = register(scan, plan);
    if (residualMm > plan.toleranceMm) return refuse("alignment", [], id);
    for (const sample of samples) cells[sample.cell]!.push(sample);
    residuals.push({ observation: id, residualMm, ...calibration });
  }
  const kept = cells.map(cell => consensus(cell, plan.toleranceMm));
  const accepted = new Set(kept.flat());
  const rejected = cells.flat().filter(s => !accepted.has(s));
  const noisy = cells.flatMap((items, i) => items.length && !kept[i]!.length ? [i] : []);
  if (noisy.length) return refuse("noise", noisy);
  return { ok: true, kept, rejected, residuals } as const;
}

function distributed(common: number[], sectors: number) {
  const rings = new Set(common.map(i => Math.floor(i / sectors)));
  const angles = new Set(common.map(i => i % sectors));
  return common.length >= 3 && rings.size >= 2 && angles.size >= 2;
}

// Every additional view needs at least three common cells spanning two
// distinct rings and sectors. Consecutive views can form an overlap chain.
function overlap(scans: readonly Observation[], kept: Sample[][], sectors: number) {
  const seen = new Set<number>();
  const counts: number[] = [];
  for (const scan of scans) {
    const cells = kept.flatMap((items, i) => items.some(s => s.observation === scan.id) ? [i] : []);
    const common = seen.size ? cells.filter(cell => seen.has(cell)) : cells;
    if (!distributed(common, sectors)) return refuse("overlap", cells, scan.id);
    counts.push(seen.size ? common.length : 0);
    for (const cell of cells) seen.add(cell);
  }
  return { ok: true, counts } as const;
}

function neighbours(cell: number, sectors: number) {
  const start = cell - cell % sectors;
  return [cell - sectors, cell + sectors, start + (cell + 1) % sectors, start + (cell + sectors - 1) % sectors];
}

function interpolate(i: number, radii: number[], plan: HandlePlan) {
  if (!plan.fill.includes(i)) return;
  const nearby = neighbours(i, plan.sectors).map(cell => radii[cell]);
  if (!nearby.every(Number.isFinite)) return;
  return nearby.reduce<number>((sum, n) => sum + n!, 0) / nearby.length;
}

function meanRadius(items: Sample[]) {
  if (!items.length) return NaN;
  return items.reduce((sum, s) => sum + s.radius, 0) / items.length;
}

function reconstruct(plan: HandlePlan, kept: Sample[][]) {
  const radii = kept.map(meanRadius);
  const thin = kept.flatMap((items, i) => items.some(s => s.radius < plan.minimumRadiusMm) ? [i] : []);
  if (thin.length) return refuse("thin", thin);
  const inferred: number[] = [];
  const points: Point[] = [];
  let maxResidualMm = 0;
  for (const [i, radius] of radii.entries()) {
    const value = Number.isNaN(radius) ? interpolate(i, radii, plan) : radius;
    if (value === undefined) return refuse("hole", [i]);
    if (!kept[i]!.length) inferred.push(i);
    const point = position(plan, i, value);
    points.push(point);
    for (const s of kept[i]!) {
      const [x, y, z] = s.point;
      maxResidualMm = Math.max(maxResidualMm, Math.hypot(x - point[0], y - point[1], z - point[2]));
    }
  }
  return { ok: true, points, inferred, maxResidualMm } as const;
}

function surface(plan: HandlePlan, points: Point[], inferred: number[]) {
  const { sectors, rings } = plan;
  const indices: number[] = [], inferredFaces: number[] = [];
  const unknown = new Set(inferred);
  const cap = points.length;
  points.push([0, 0, 0], [0, 0, plan.lengthMm]);
  function add(a: number, b: number, c: number) {
    if (a >= cap || [a, b, c].some(i => unknown.has(i))) inferredFaces.push(indices.length / 3);
    indices.push(a, b, c);
  }
  const last = (rings - 1) * sectors;
  for (let i = 0; i < sectors; ++i) {
    const next = (i + 1) % sectors;
    add(cap, next, i);
    add(cap + 1, last + i, last + next);
    for (let row = 0; row < last; row += sectors) {
      const a = row + i, b = row + next;
      add(a, b, b + sectors);
      add(a, b + sectors, a + sectors);
    }
  }
  // errorMm=0 denotes the triangulation itself, not an accuracy claim about the source.
  const mesh: Mesh = { ...design, points, indices, errorMm: 0 };
  return { mesh, inferredFaces };
}

// For strip meshes, do not bridge a missing input triangle merely because its
// corners survived. Unorganized points have no faces to preserve.
function support(scans: readonly Observation[], kept: Sample[][]) {
  const keys = new Set<string>();
  const cloud = new Set<number>();
  const samples = kept.flat();
  for (const { id, data } of scans) {
    const byIndex = new Map(samples.filter(s => s.observation === id).map(s => [s.index, s.cell]));
    if ("indices" in data) addTriangles(data.indices, byIndex, keys);
    else for (const cell of byIndex.values()) cloud.add(cell);
  }
  return (cells: number[]) => cells.every(i => cloud.has(i)) || keys.has([...cells].sort().join(":"));
}

function addTriangles(indices: readonly number[], byIndex: Map<number, number>, keys: Set<string>) {
  for (let i = 0; i < indices.length; i += 3) {
    const cells = indices.slice(i, i + 3).map(index => byIndex.get(index));
    keys.add(cells.sort().join(":"));
  }
}

function checkSurface(mesh: Mesh, inferred: number[], supported: (cells: number[]) => boolean) {
  const unknown = new Set(inferred);
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const cells = mesh.indices.slice(i, i + 3);
    if (!unknown.has(i / 3) && !supported(cells)) return refuse("hole", cells);
  }
  if (inspectMesh(mesh).defects.length) return refuse("invalid-surface");
  return undefined;
}

/** Reconstruct one radially sampled handle in design mm. Never edits the observations. */
export function reconstructHandle(plan: HandlePlan, scans: readonly Observation[]) {
  try {
    const refused = admit(plan, scans);
    if (refused) return refused;
    const observations = combine(plan, scans);
    if (!observations.ok) return observations;
    const { kept, rejected, residuals } = observations;
    const coverage = overlap(scans, kept, plan.sectors);
    if (!coverage.ok) return coverage;
    const result = reconstruct(plan, kept);
    if (!result.ok) return result;
    const { mesh, inferredFaces } = surface(plan, result.points, result.inferred);
    const issue = checkSurface(mesh, inferredFaces, support(scans, kept));
    if (issue) return issue;
    return {
      ok: true as const, mesh, inferredFaces, observations: kept,
      registration: residuals.map((row, i) => ({ ...row, overlapCells: coverage.counts[i]! })),
      uncertainty: { maxResidualMm: result.maxResidualMm, sourceErrorMm: null },
      repairs: { rejected, interpolated: result.inferred, cappedEnds: 2 },
    };
  } catch {
    return refuse("invalid-input");
  }
}
