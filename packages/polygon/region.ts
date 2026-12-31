import { design, maxFaces, triangles, type Mesh, type Point } from "../analysis/geometry.ts";
import { edgeKey, incidence, inspectMesh } from "../analysis/inspect.ts";

export type Edge = readonly [number, number];
export type Pick =
  | { kind: "vertices"; ids: readonly number[] }
  | { kind: "edges"; ids: readonly Edge[] }
  | { kind: "faces"; ids: readonly number[]; grow?: "ring" | "connected" };

export function checkBudget(count: number, limit: number) {
  if (!Number.isInteger(limit) || limit > maxFaces || count > limit) {
    throw new RangeError("Polygon face budget exceeded");
  }
}

function checkSurface(mesh: Mesh) {
  if (mesh.errorMm !== 0) throw new RangeError("Edit the mesh itself, not an uncertain surface");
  const defect = inspectMesh(mesh).defects.find(d => d.kind !== "open-edge");
  if (defect) throw new RangeError(`Invalid polygon surface: ${defect.kind}`);
}

export function surface(points: readonly Point[], indices: readonly number[]): Mesh {
  const mesh = { ...design, errorMm: 0, points, indices };
  checkSurface(mesh);
  return Object.freeze({
    ...mesh, indices: Object.freeze([...indices]),
    points: Object.freeze(points.map(p => Object.freeze([...p] as Point))),
  });
}

export function canonical(a: number, b: number): Edge {
  return a < b ? [a, b] : [b, a];
}

export function edgesOf(mesh: Mesh) {
  return incidence(triangles(mesh)).edges;
}

export function corners(mesh: Mesh, face: number) {
  return mesh.indices.slice(face * 3, face * 3 + 3);
}

function sorted(ids: Iterable<number>) {
  return [...new Set(ids)].sort((a, b) => a - b);
}

function checked(ids: readonly number[], count: number) {
  for (const id of ids) {
    if (!Number.isInteger(id) || id < 0 || id >= count) throw new RangeError("Unknown selection ID");
  }
  if (new Set(ids).size !== ids.length) throw new RangeError("Duplicate selection");
  return sorted(ids);
}

function selectedEdges(mesh: Mesh, ids: readonly Edge[]) {
  const available = edgesOf(mesh);
  const edges: Edge[] = [];
  for (const pair of ids) {
    if (!Array.isArray(pair) || pair.length !== 2) throw new RangeError("Expected edge pair");
    checked(pair, mesh.points.length);
    const edge = canonical(pair[0], pair[1]);
    if (!available.delete(edgeKey(...edge))) throw new RangeError("Unknown or repeated edge");
    edges.push(Object.freeze(edge));
  }
  return edges.sort(([a, b], [c, d]) => a - c || b - d);
}

function selectedFaces(mesh: Mesh, pick: Extract<Pick, { kind: "faces" }>) {
  const count = mesh.indices.length / 3;
  const seeds = checked(pick.ids, count);
  if (pick.grow === undefined) return seeds;
  // checkSurface admits exactly one edge-connected manifold.
  if (pick.grow === "connected") return Array.from({ length: count }, (_, i) => i);
  if (pick.grow !== "ring") throw new RangeError("Unknown growth mode");
  const ring = new Set(seeds);
  const initial = new Set(seeds);
  for (const { faces } of edgesOf(mesh).values()) {
    if (faces.some(id => initial.has(id))) faces.forEach(id => ring.add(id));
  }
  return sorted(ring);
}

export class Region {
  readonly #source: Mesh;
  readonly #points: Point[];
  readonly #indices: number[];
  readonly vertices: readonly number[];
  readonly edges: readonly Edge[];
  readonly faces: readonly number[];

  constructor(mesh: Mesh, pick: Pick) {
    checkSurface(mesh);
    if (!Array.isArray(pick.ids) || !pick.ids.length || pick.ids.length > mesh.indices.length) {
      throw new RangeError("Empty or excessive selection");
    }
    this.#source = mesh;
    this.#points = mesh.points.map(p => [...p]);
    this.#indices = [...mesh.indices];
    this.faces = Object.freeze(pick.kind === "faces" ? selectedFaces(mesh, pick) : []);
    this.edges = Object.freeze(pick.kind === "edges" ? selectedEdges(mesh, pick.ids) : []);
    const vertices = pick.kind === "vertices" ? checked(pick.ids, mesh.points.length)
      : sorted([...this.edges.flat(), ...this.faces.flatMap(f => corners(mesh, f))]);
    if (!vertices.length) throw new RangeError("Unknown selection kind");
    this.vertices = Object.freeze(vertices);
    Object.freeze(this);
  }

  static check(mesh: Mesh, region: Region) {
    if (!(region instanceof Region) || mesh !== region.#source
      || mesh.points.length !== region.#points.length || mesh.indices.length !== region.#indices.length
      || region.#indices.some((id, i) => mesh.indices[i] !== id)
      || region.#points.some((p, i) => p.some((x, j) => mesh.points[i]?.[j] !== x))) {
      throw new RangeError("Stale polygon selection");
    }
    // Recheck frame, error, and tuple lengths on mutable caller inputs.
    triangles(mesh);
    if (mesh.errorMm !== 0) throw new RangeError("Changed surface error");
  }
}

export function selectRegion(mesh: Mesh, pick: Pick): Region {
  return new Region(mesh, pick);
}
