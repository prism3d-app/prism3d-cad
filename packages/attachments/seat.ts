import { design, vector, type Mesh, type Point } from "../analysis/geometry.ts";
import { inspectMesh } from "../analysis/inspect.ts";
import { identifier } from "../evaluation/protocol.ts";
import { checkBudget, corners, edgesOf } from "../polygon/region.ts";

export interface Axis {
  readonly name: string;
  readonly origin: Point;
  readonly direction: Point;
}

/** Right-handed local frame; positive axial distance points out of the stock. */
export function frame({ name, origin, direction }: Axis) {
  vector(origin);
  vector(direction);
  const z = direction.findIndex(x => x !== 0);
  const sign = direction[z]!;
  if (!identifier(name) || direction.filter(Boolean).length !== 1 || Math.abs(sign) !== 1) {
    throw new RangeError("Expected a named signed coordinate axis");
  }
  const x = (z + 1) % 3, y = (z + 2) % 3;
  return {
    height: (p: Point) => sign * (p[z]! - origin[z]!),
    local: (p: Point): Point => [p[x]! - origin[x]!, sign * (p[y]! - origin[y]!), sign * (p[z]! - origin[z]!)],
    world: ([u, v, w]: Point): Point => {
      const result: [number, number, number] = [...origin];
      result[x] = origin[x]! + u;
      result[y] = origin[y]! + sign * v;
      result[z] = origin[z]! + sign * w;
      return result;
    },
    atSeat: (p: Point): Point => {
      const result: [number, number, number] = [...p];
      result[z] = origin[z]!;
      return result;
    },
  };
}

export function solid(mesh: Mesh, maxFaces: number) {
  checkBudget(mesh.indices.length / 3, maxFaces);
  if (mesh.errorMm !== 0 || inspectMesh(mesh).volumeMm3 === null) throw new RangeError("Expected one exact mesh solid");
  return mesh;
}

/** Reverse the retained open edges to orient the missing seat outwards. */
function openEdges(mesh: Mesh) {
  const next = new Map<number, number>();
  for (const { edge: [a, b], faces } of edgesOf(mesh).values()) {
    if (faces.length !== 1) continue;
    if (next.has(b)) throw new RangeError("Ambiguous seat boundary");
    next.set(b, a);
  }
  return next;
}

function boundary(mesh: Mesh) {
  const next = openEdges(mesh);
  const loop: number[] = [];
  let at = next.keys().next().value;
  while (at !== undefined && next.has(at)) {
    loop.push(at);
    const previous = at;
    at = next.get(previous);
    next.delete(previous);
  }
  if (loop.length < 3 || at !== loop[0] || next.size) throw new RangeError("Expected a single uncut seat");
  return loop;
}

// Retain one half. Either lift off an existing flat cap or split a solid
// strictly across its edges; never invent a choice at a touching vertex.
export function seat(mesh: Mesh, axis: Axis, split: boolean, maxFaces: number) {
  solid(mesh, maxFaces);
  const basis = frame(axis);
  const heights = mesh.points.map(basis.height);
  if (split ? heights.includes(0) : heights.some(h => h > 0)) throw new RangeError("Invalid seat plane");
  const points: Point[] = [], indices: number[] = [];
  const mapped = new Map<string, number>();
  function index(key: string, p: Point) {
    if (!mapped.has(key)) mapped.set(key, points.push(p) - 1);
    return mapped.get(key)!;
  }
  function crossing(a: number, b: number) {
    // Same edge order on both halves, including when the axis reverses.
    const i = Math.min(a, b), j = Math.max(a, b);
    const p = mesh.points[i]!, q = mesh.points[j]!;
    const t = heights[i]! / (heights[i]! - heights[j]!);
    const at = (k: number) => p[k]! + t * (q[k]! - p[k]!);
    return index(`${i}:${j}`, basis.atSeat([at(0), at(1), at(2)]));
  }
  for (let f = 0; f < mesh.indices.length / 3; f++) {
    const ids = corners(mesh, f);
    if (ids.every(i => heights[i] === 0)) continue;
    const polygon: number[] = [];
    ids.forEach((a, k) => {
      const b = ids[(k + 1) % 3]!;
      if (heights[a]! <= 0) polygon.push(index(String(a), mesh.points[a]!));
      if (heights[a]! * heights[b]! < 0) polygon.push(crossing(a, b));
    });
    for (let k = 2; k < polygon.length; k++) indices.push(polygon[0]!, polygon[k - 1]!, polygon[k]!);
  }
  checkBudget(indices.length / 3, maxFaces);
  const stock = { ...design, errorMm: 0, points, indices };
  const loop = boundary(stock);
  return { stock, loop, basis };
}
