import { clearance, lengthMm, nearer, pointFace } from "../analysis/distance.ts";
import { maxFaces, roundingMm, triangles, vector, type Mesh, type Point, type Triangle } from "../analysis/geometry.ts";
import { edgeKey } from "../analysis/inspect.ts";
import { annulus, circle, featureMesh } from "../attachments/feature.ts";
import { boundary, solid } from "../attachments/seat.ts";
import {
  fromMountFrame, resolveMeasuredMount, toMountFrame, witnessKey, WitnessRefusal, type MeasuredMountSelection, type WitnessRef,
} from "./measured-mount.ts";
import type { Witness } from "./fit.ts";
import { dot, finite } from "./registration.ts";

export interface MountReplacement {
  readonly mount: MeasuredMountSelection;
  /** Two non-touching selected disks on the source mesh, keyed by fitted bore name. */
  readonly patches: readonly { readonly bore: string; readonly faces: readonly number[] }[];
  readonly retained: readonly WitnessRef[];
  readonly maxMeasuredOffsetMm: number;
  readonly minWallMm: number;
  readonly sides: number;
  readonly maxFaces: number;
}

class Refusal {
  constructor(readonly reason: "budget" | "invalid-input" | "invalid-source" | "patch" | "deviation" | "wall" | "invalid-result",
    readonly region: string) {}
}

type ResolvedFit = Extract<ReturnType<typeof resolveMeasuredMount>, { ok: true }>;
type Sketch = ResolvedFit["sketch"][number];
type Patch = { bore: string; ids: Set<number>; rim: number[]; source: Triangle[] };

/** Drop unused vertices, keeping the exact coordinates and winding of every retained face. */
function compact(mesh: Mesh, indices: number[]): Mesh {
  const points: Point[] = [];
  const remap = new Map<number, number>();
  return { ...mesh, points, indices: indices.map(id => {
    if (!remap.has(id)) remap.set(id, points.push([...mesh.points[id]!]) - 1);
    return remap.get(id)!;
  }) };
}

function projectedSide(a: Point, b: Point, p: Point) {
  return ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]))
    / Math.hypot(b[0] - a[0], b[1] - a[1]);
}

function validRim(rim: Point[], z: number, tolerance: number) {
  return rim.every((a, i) => {
    const j = (i + 1) % rim.length, b = rim[j]!;
    return Math.abs(a[2] - z) <= tolerance && rim.every((p, k) =>
      k === i || k === j || projectedSide(a, b, p) > roundingMm);
  });
}

function onSurface(data: readonly Witness[], source: Triangle[], limit: number, region: string) {
  let upperMm = 0;
  for (const row of data) {
    const p = vector(row.point);
    const closest = source.reduce((best, face) => {
      const d = pointFace(p, face);
      return nearer(d, best) ? d : best;
    }, pointFace(p, source[0]!));
    upperMm = Math.max(upperMm, lengthMm(closest) + roundingMm);
  }
  if (upperMm > limit) throw new Refusal("deviation", region);
  return upperMm;
}

function patchFaces(all: Triangle[], options: MountReplacement, bore: string) {
  const matches = options.patches.filter(patch => patch.bore === bore);
  const faces = matches[0]?.faces;
  if (matches.length !== 1 || !Array.isArray(faces) || !faces.length || faces.length >= all.length) {
    throw new Refusal("patch", bore);
  }
  const ids = new Set(faces);
  if (ids.size !== faces.length || faces.some(id => !Number.isInteger(id) || !all[id])) throw new Refusal("patch", bore);
  return ids;
}

function sourcePatch(mesh: Mesh, all: Triangle[], options: MountReplacement, bore: string): Patch {
  const ids = patchFaces(all, options, bore);
  // Keep original IDs for the seam. The temporary surface is only for extracting its boundary.
  const source = all.filter(face => ids.has(face.face));
  const vertices = [...new Set(source.flatMap(face => face.ids))];
  const edges = new Set(source.flatMap(({ ids: [a, b, c] }) => [edgeKey(a!, b!), edgeKey(b!, c!), edgeKey(c!, a!)]));
  if (vertices.length - edges.size + source.length !== 1) throw new Refusal("patch", bore);
  const toLocal = new Map(vertices.map((id, i) => [id, i]));
  try {
    const rim = boundary({ ...mesh, points: vertices.map(id => mesh.points[id]!),
      indices: source.flatMap(face => face.ids.map(id => toLocal.get(id)!)) }).reverse();
    return { bore, ids, rim: rim.map(id => vertices[id]!), source };
  } catch {
    throw new Refusal("patch", bore);
  }
}

function retainedData(options: MountReplacement, fit: ResolvedFit) {
  const { retained } = options;
  if (!Array.isArray(retained) || retained.length < 3 || retained.length > 128) throw new Refusal("invalid-input", "retained");
  const witnesses = retained.map(ref => fit.resolve(ref, "retained"));
  const selected = new Set([...fit.seat.samples, ...fit.fitted.flatMap(row => row.residuals)].map(witnessKey));
  for (const row of witnesses) {
    const id = witnessKey(row);
    if (selected.has(id)) throw new Refusal("invalid-input", "retained");
    selected.add(id);
  }
  return witnesses;
}

function cut(mesh: Mesh, patch: Patch, sketch: Sketch, fit: ResolvedFit, profile: Point[], offset: number) {
  const rim = patch.rim.map(id => toMountFrame(fit.datum, mesh.points[id]!));
  const [x, y, z] = toMountFrame(fit.datum, sketch.center);
  if (dot(sketch.axis, fit.datum.normal) >= 0 || !validRim(rim, z, fit.toleranceMm)) throw new Refusal("patch", patch.bore);
  const loop = profile.map(([a, b]): Point => [a + x, b + y, 0]);
  try {
    const ring = annulus(patch.rim, rim, loop, offset);
    const { skin } = featureMesh(([a, b, c]) => fromMountFrame(fit.datum, [a, b, c + z]),
      loop, -sketch.depthMm);
    return { skin, indices: [...ring, ...skin.indices.map(id => id + offset)] };
  } catch {
    throw new Refusal("patch", patch.bore);
  }
}

function checkWall(stock: Mesh, skin: Mesh, minimum: number, region: string) {
  const gap = clearance(stock, skin);
  const lower = gap.distanceMm - gap.errorMm;
  if (lower < minimum) throw new Refusal("wall", region);
  return lower;
}

function stockAndPatches(grip: Mesh, all: Triangle[], options: MountReplacement, fit: ResolvedFit) {
  const sketches = [...fit.sketch].sort((a, b) => a.name < b.name ? -1 : 1);
  const patches = sketches.map(sketch => sourcePatch(grip, all, options, sketch.name));
  const a = new Set(patches[0]!.source.flatMap(face => face.ids));
  if (patches[1]!.source.some(face => face.ids.some(id => a.has(id)))) throw new Refusal("patch", "mount");
  const retained = all.filter(face => !patches.some(patch => patch.ids.has(face.face)));
  const { sides, maxFaces: limit } = options;
  const total = patches.reduce((sum, patch) => sum + patch.rim.length + 4 * sides - 2, retained.length);
  if (total > limit) throw new Refusal("budget", "mount");
  return { patches, sketches, retained };
}

function rebuild(grip: Mesh, options: MountReplacement, fit: ResolvedFit) {
  const all = triangles(grip);
  const { patches, sketches, retained } = stockAndPatches(grip, all, options, fit);
  const retainedIds = retained.flatMap(face => face.ids);
  const stock = compact(grip, retainedIds);
  const kept = retainedData(options, fit);
  const measuredUpperMm = onSurface(kept, retained, options.maxMeasuredOffsetMm, "retained");
  const seatUpperMm = onSurface(fit.seat.samples, all, options.maxMeasuredOffsetMm, fit.seat.name);
  const points = [...grip.points], indices = [...retainedIds];
  const edits = patches.map((patch, i) => {
    const measured = fit.fitted.find(bore => bore.name === patch.bore)!;
    const sourceUpperMm = onSurface(measured.residuals, patch.source, options.maxMeasuredOffsetMm, patch.bore);
    const sketch = sketches[i]!;
    const { skin, indices: replacement } = cut(grip, patch, sketch, fit, circle(sketch.diameterMm / 2, options.sides), points.length);
    const stockWallLowerMm = checkWall(stock, skin, options.minWallMm, patch.bore);
    const first = indices.length / 3;
    points.push(...skin.points);
    indices.push(...replacement);
    return { skin, report: { bore: patch.bore, sourceUpperMm, stockWallLowerMm, first, count: replacement.length / 3 } };
  });
  const webLowerMm = checkWall(edits[0]!.skin, edits[1]!.skin, options.minWallMm, "spacing");
  const mesh = compact({ ...grip, points }, indices);
  try { solid(mesh, options.maxFaces); }
  catch { throw new Refusal("invalid-result", "mount"); }
  return { mesh, rebuilt: edits.map(edit => edit.report), seatUpperMm, webLowerMm,
    retained: { fromFaces: retained.map(face => face.face), surfaceDeviationMm: 0, measuredUpperMm, witnesses: kept } };
}

function admit(options: MountReplacement) {
  if (!Array.isArray(options.patches) || options.patches.length !== 2
    || !finite(options.maxMeasuredOffsetMm) || !finite(options.minWallMm)) throw new Refusal("invalid-input", "mount");
  checkMeshLimits(options.sides, options.maxFaces);
}

function checkMeshLimits(sides: number, limit: number) {
  if (!Number.isInteger(sides) || sides < 8 || sides > 128 || sides % 4 !== 0
    || !Number.isInteger(limit) || limit < 1 || limit > maxFaces) throw new Refusal("invalid-input", "mount");
}

function checkSource(grip: Mesh, limit: number) {
  if (grip.indices.length / 3 > limit) throw new Refusal("budget", "grip");
  try { solid(grip, limit); }
  catch { throw new Refusal("invalid-source", "grip"); }
}

/** Preview a checked two-pocket replacement. The caller owns the grip, face selection and observations. */
export function replaceMeasuredMount(grip: Mesh, options: MountReplacement, accepted: readonly Witness[]) {
  try {
    admit(options);
    checkSource(grip, options.maxFaces);
    const fit = resolveMeasuredMount(options.mount, accepted);
    if (!fit.ok) return fit;
    const { resolve: _, ...proposal } = fit;
    return { ...proposal, ...rebuild(grip, options, fit) };
  } catch (error) {
    if (error instanceof Refusal || error instanceof WitnessRefusal) {
      return { ok: false as const, reason: error.reason, region: error.region };
    }
    return { ok: false as const, reason: "invalid-input" as const, region: "mount" };
  }
}
