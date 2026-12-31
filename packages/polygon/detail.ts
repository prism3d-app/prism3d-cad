import { distanceToMesh } from "../analysis/distance.ts";
import {
  design, dot, scale, sub, triangles, vector, type Mesh, type Point, type Triangle,
} from "../analysis/geometry.ts";
import { incidence } from "../analysis/inspect.ts";
import { checkBudget, corners, Region, surface } from "./region.ts";
import { identity, result, type EditResult } from "./result.ts";

export type DetailEdit =
  | { kind: "subdivide" }
  | { kind: "adaptive"; splitAboveMm2: number }
  | { kind: "simplify" };

export interface DetailBudget {
  maxFaces: number;
  maxDeviationMm: number;
}

function dimensions(mesh: Mesh) {
  const axis = (i: number) => mesh.points.map(p => p[i]!);
  const bound = (select: (...x: number[]) => number): Point =>
    [select(...axis(0)), select(...axis(1)), select(...axis(2))];
  return { faces: mesh.indices.length / 3, minMm: bound(Math.min), maxMm: bound(Math.max) };
}

export interface DetailResult extends EditResult {
  before: ReturnType<typeof dimensions>;
  after: ReturnType<typeof dimensions>;
  deviationUpperMm: number;
}

// One triangle versus a fan with the same outer edges. Projecting the
// centre strictly inside partitions the base into three triangles. Pair
// those with the fan by barycentric coordinates: only the centre moves,
// so its distance bounds every point in BOTH directions, even at a crease.
export function fanDeviation(mesh: Mesh, ids: number[], centre: Point) {
  const base: Mesh = {
    ...design, errorMm: 0, points: ids.map(i => mesh.points[i]!), indices: [0, 1, 2],
  };
  const face = triangles(base)[0]!;
  const p = vector(centre);
  if (face.edges.some(e => dot(e.inward, sub(p, e.start)) <= 0n)) {
    throw new RangeError("Fan centre projects outside the triangle interior");
  }
  if (!dot(face.normal, sub(p, face.corners[0]!))) return 0;
  const gap = distanceToMesh(centre, base);
  return gap.distanceMm + gap.errorMm;
}

export function areaThreshold(area: number) {
  if (!Number.isFinite(area) || area <= 0 || area > 1e13 || !Number.isInteger(area * scale ** 2)) {
    throw new RangeError("Invalid area threshold");
  }
  const twice = BigInt(area * scale ** 2) * 2n;
  return twice * twice;
}

function splitFaces(mesh: Mesh, region: Region, edit: Exclude<DetailEdit, { kind: "simplify" }>) {
  if (!region.faces.length) throw new RangeError("Select faces to refine");
  if (edit.kind === "subdivide") return region.faces;
  const threshold = areaThreshold(edit.splitAboveMm2);
  const faces = triangles(mesh);
  return region.faces.filter(id => {
    const { normal } = faces[id]!;
    return dot(normal, normal) > threshold;
  });
}

export function centroid(points: readonly Point[], a: number, b: number, c: number): Point {
  const mean = (i: number) => {
    const x = points[a]![i]!, y = points[b]![i]!, z = points[c]![i]!;
    return x === y && y === z ? x : (x + y + z) / 3;
  };
  return [mean(0), mean(1), mean(2)];
}

function subdivide(mesh: Mesh, ids: readonly number[], limit: number) {
  checkBudget(mesh.indices.length / 3 + 2 * ids.length, limit);
  const points = [...mesh.points], indices = [...mesh.indices];
  const faces = identity(indices.length / 3);
  let deviation = 0;
  for (const face of ids) {
    const [a, b, c] = corners(mesh, face) as [number, number, number];
    const centre = centroid(points, a, b, c);
    deviation = Math.max(deviation, fanDeviation(mesh, [a, b, c], centre));
    const id = points.push(centre) - 1;
    faces[face] = null;
    indices[face * 3 + 2] = id;
    indices.push(b, c, id, c, a, id);
  }
  return { edit: result(mesh, surface(points, indices), faces), deviation };
}

function fanBase(faces: Triangle[], incident: number[], vertex: number) {
  if (incident.length !== 3) throw new RangeError("Expected three incident triangles");
  const sides = incident.map(id => {
    const ids = faces[id]!.ids;
    const i = ids.indexOf(vertex);
    return [ids[(i + 1) % 3]!, ids[(i + 2) % 3]!] as const;
  });
  const [a, b] = sides[0]!;
  const c = sides.find(([start]) => start === b)?.[1];
  if (c === undefined || !sides.some(([start, end]) => start === c && end === a)) {
    throw new RangeError("Open fan cannot be simplified");
  }
  return [a, b, c];
}

function replacements(mesh: Mesh, region: Region) {
  const source = triangles(mesh);
  const { vertices } = incidence(source);
  const replace = new Map<number, number[]>();
  let deviation = 0;
  for (const id of region.vertices) {
    const incident = vertices.get(id)!;
    const base = fanBase(source, incident, id);
    if (incident.some(face => replace.has(face))) throw new RangeError("Overlapping fans");
    deviation = Math.max(deviation, fanDeviation(mesh, base, mesh.points[id]!));
    for (const face of incident) replace.set(face, []);
    replace.set(incident[0]!, base);
  }
  return { replace, deviation };
}

function simplify(mesh: Mesh, region: Region) {
  if (region.faces.length || region.edges.length) throw new RangeError("Select fan centres by vertex");
  const { replace, deviation } = replacements(mesh, region);
  const removed = new Set(region.vertices);
  const points: Point[] = [];
  const vertices = mesh.points.map((p, i) => removed.has(i) ? null : points.push(p) - 1);
  const indices: number[] = [];
  const faces = identity(mesh.indices.length / 3).map((_, face) => {
    const next = indices.length / 3;
    const ids = replace.get(face) ?? corners(mesh, face);
    indices.push(...ids.map(i => vertices[i]!));
    return replace.has(face) ? null : next;
  });
  return { edit: result(mesh, surface(points, indices), faces, vertices), deviation };
}

/** One pass; all requested changes must fit or no result is returned. */
export function refineRegion(
  mesh: Mesh, region: Region, edit: DetailEdit, budget: DetailBudget,
): DetailResult {
  const { maxFaces, maxDeviationMm } = budget;
  checkBudget(mesh.indices.length / 3, maxFaces);
  if (!Number.isFinite(maxDeviationMm) || maxDeviationMm < 0) throw new RangeError("Invalid deviation budget");
  Region.check(mesh, region);
  if (edit.kind !== "simplify" && edit.kind !== "subdivide" && edit.kind !== "adaptive") {
    throw new RangeError("Unsupported detail operation");
  }
  const change = edit.kind === "simplify" ? simplify(mesh, region)
    : subdivide(mesh, splitFaces(mesh, region, edit), maxFaces);
  if (change.deviation > maxDeviationMm) throw new RangeError("Deviation budget exceeded");
  return {
    ...change.edit, before: dimensions(mesh), after: dimensions(change.edit.mesh),
    deviationUpperMm: change.deviation,
  };
}
