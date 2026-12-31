import type { Mesh } from "../analysis/geometry.ts";
import { edgeKey } from "../analysis/inspect.ts";
import { canonical, corners, edgesOf, type Edge } from "./region.ts";

export interface EditResult {
  mesh: Mesh;
  capFaces: readonly number[];
  remap: {
    vertices: (number | null)[];
    faces: (number | null)[];
    edges: { from: Edge; to: Edge | null }[];
  };
  affected: { before: number[]; after: number[] };
}

export function identity(count: number): (number | null)[] {
  return Array.from({ length: count }, (_, i) => i);
}

// Missing correspondence is explicit. Never search by proximity or assume an
// old face ID still means the same thing just because it is in range.
export function result(
  source: Mesh, mesh: Mesh, faces = identity(source.indices.length / 3),
  vertices = identity(source.points.length),
): EditResult {
  const available = edgesOf(mesh);
  const edges = Array.from(edgesOf(source).values(), ({ edge: [a, b] }) => {
    const from = canonical(a, b);
    const x = vertices[a], y = vertices[b];
    const pair = x == null || y == null ? null : canonical(x, y);
    const to = pair && available.has(edgeKey(...pair)) ? pair : null;
    return { from, to };
  });
  const before: number[] = [];
  const unchanged = new Set<number>();
  faces.forEach((id, face) => {
    if (id === null || corners(source, face).some(i => {
      const next = vertices[i];
      return next == null || source.points[i]!.some((x, j) => x !== mesh.points[next]![j]);
    })) before.push(face);
    else unchanged.add(id);
  });
  const after = Array.from({ length: mesh.indices.length / 3 }, (_, i) => i).filter(i => !unchanged.has(i));
  return { mesh, capFaces: [], remap: { vertices, faces, edges }, affected: { before, after } };
}
