import { cross, dot, sub, vector, type Mesh, type Point } from "../analysis/geometry.ts";
import { edgeKey } from "../analysis/inspect.ts";
import { checkBudget, corners, edgesOf, Region, surface, type Edge } from "./region.ts";
import { identity, result } from "./result.ts";

function orderedLoop(edges: Edge[]) {
  const next = new Map(edges);
  const loop: number[] = [];
  let at = edges[0]?.[0];
  while (at !== undefined && next.has(at)) {
    loop.push(at);
    const following = next.get(at);
    next.delete(at);
    at = following;
  }
  if (loop.length < 3 || loop.length !== edges.length || at !== loop[0]) {
    throw new RangeError("Expected one simple boundary loop");
  }
  return loop;
}

function convexLoop(mesh: Mesh, edges: Edge[]) {
  const loop = orderedLoop(edges);
  const pts = loop.map(i => vector(mesh.points[i]!));
  const a = pts[0]!;
  const normal = cross(sub(pts[1]!, a), sub(pts[2]!, a));
  for (const [i, p] of pts.entries()) {
    if (dot(normal, sub(p, a))) throw new RangeError("Nonplanar patch");
    const end = pts[(i + 1) % pts.length]!;
    const inward = cross(normal, sub(end, p));
    for (const q of pts) {
      if (q !== p && q !== end && dot(inward, sub(q, p)) <= 0n) {
        throw new RangeError("Expected strictly convex boundary");
      }
    }
  }
  return { loop, normal };
}

export function fill(mesh: Mesh, region: Region, limit: number) {
  const edges = edgesOf(mesh);
  const boundary = region.edges.map(pair => {
    const entry = edges.get(edgeKey(...pair))!;
    if (entry.faces.length !== 1) throw new RangeError("Not an open edge");
    return entry.edge;
  });
  const { loop } = convexLoop(mesh, boundary);
  checkBudget(mesh.indices.length / 3 + loop.length - 2, limit);
  const indices = [...mesh.indices];
  for (let i = 2; i < loop.length; i++) indices.push(loop[0]!, loop[i]!, loop[i - 1]!);
  return result(mesh, surface(mesh.points, indices));
}

function rim(mesh: Mesh, region: Region) {
  const boundary = new Map<number, Edge>();
  for (const face of region.faces) {
    const ids = corners(mesh, face);
    ids.forEach((a, i) => {
      const b = ids[(i + 1) % 3]!;
      const key = edgeKey(a, b);
      if (!boundary.delete(key)) boundary.set(key, [a, b]);
    });
  }
  const { loop, normal } = convexLoop(mesh, [...boundary.values()]);
  if (loop.length !== region.vertices.length || region.faces.length !== loop.length - 2) {
    throw new RangeError("Expected a patch without interior vertices");
  }
  return { loop, normal };
}

export type PatchEdit =
  | { kind: "extrude"; offsetMm: Point }
  | { kind: "inset"; distanceMm: number };

function inset(points: Point[], distance: number): Point[] {
  const bounds = [0, 1, 2].map(i => {
    const axis = points.map(p => p[i]!);
    return [Math.min(...axis), Math.max(...axis)] as const;
  });
  const spans = bounds.filter(([lo, hi]) => hi > lo);
  if (points.length !== 4 || spans.length !== 2 || !(distance > 0) || !Number.isFinite(distance)
    || spans.some(([lo, hi]) => hi - lo <= 2 * distance)) {
    throw new RangeError("Inset requires room inside an axis-aligned rectangle");
  }
  return points.map(p => {
    const move = (i: number) => {
      const [lo, hi] = bounds[i]!;
      if (lo === hi) return lo;
      if (p[i] === lo) return lo + distance;
      if (p[i] === hi) return hi - distance;
      throw new RangeError("Not an axis-aligned rectangle");
    };
    return [move(0), move(1), move(2)];
  });
}

export function patch(mesh: Mesh, region: Region, edit: PatchEdit, limit: number) {
  const { loop, normal } = rim(mesh, region);
  checkBudget(mesh.indices.length / 3 + 2 * loop.length, limit);
  const points = loop.map(i => mesh.points[i]!);
  const inner = new Map(loop.map((id, i) => [id, mesh.points.length + i]));
  let cap: Point[];
  if (edit.kind === "inset") cap = inset(points, edit.distanceMm);
  else {
    if (dot(normal, vector(edit.offsetMm)) <= 0n) throw new RangeError("Extrude toward the front");
    const [dx, dy, dz] = edit.offsetMm;
    cap = points.map(([x, y, z]) => [x + dx, y + dy, z + dz]);
  }
  const indices = [...mesh.indices];
  const faces = identity(indices.length / 3);
  for (const face of region.faces) {
    faces[face] = null;
    corners(mesh, face).forEach((v, i) => { indices[face * 3 + i] = inner.get(v)!; });
  }
  loop.forEach((a, i) => {
    const b = loop[(i + 1) % loop.length]!;
    indices.push(a, b, inner.get(b)!, a, inner.get(b)!, inner.get(a)!);
  });
  return { ...result(mesh, surface([...mesh.points, ...cap], indices), faces), capFaces: region.faces };
}
