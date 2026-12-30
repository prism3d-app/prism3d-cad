import { boxDistanceSquared, design, dot, scale, triangles, type Mesh, type Triangle } from "./geometry.ts";
import { intersects } from "./distance.ts";

export type Defect =
  | { kind: "open-edge" | "non-manifold-edge" | "winding"; edge: [number, number]; faces: number[] }
  | { kind: "non-manifold-vertex"; vertex: number; faces: number[] }
  | { kind: "self-intersection" | "disconnected" | "inverted"; faces: number[] };

interface Incidence {
  edge: [number, number];
  faces: number[];
  balance: number;
}

function incidence(faces: Triangle[]) {
  const edges = new Map<string, Incidence>();
  const vertices = new Map<number, number[]>();
  for (const { face, ids } of faces) {
    ids.forEach((from, i) => {
      const to = ids[(i + 1) % 3]!;
      const key = `${Math.min(from, to)}:${Math.max(from, to)}`;
      const entry: Incidence = edges.get(key) ?? { edge: [from, to], faces: [], balance: 0 };
      entry.balance += from < to ? 1 : -1;
      entry.faces.push(face);
      edges.set(key, entry);
      const incident = vertices.get(from) ?? [];
      incident.push(face);
      vertices.set(from, incident);
    });
  }
  return { edges, vertices };
}

function checkEdges(edges: Map<string, Incidence>, count: number, defects: Defect[]) {
  const neighbors = Array.from({ length: count }, () => new Set<number>());
  for (const { edge, faces, balance } of edges.values()) {
    const first = faces[0]!;
    for (const face of faces.slice(1)) {
      neighbors[first]!.add(face);
      neighbors[face]!.add(first);
    }
    if (faces.length === 1) defects.push({ kind: "open-edge", edge, faces });
    else if (faces.length > 2) defects.push({ kind: "non-manifold-edge", edge, faces });
    else if (balance) defects.push({ kind: "winding", edge, faces });
  }
  return neighbors;
}

// Restrict the same traversal to one vertex's incident faces to detect a
// pinched vertex even if the fans connect elsewhere on the surface.
function groups(ids: number[], neighbors: Set<number>[]) {
  const remaining = new Set(ids);
  const result: number[][] = [];
  for (const id of ids) {
    if (!remaining.delete(id)) continue;
    const group = [id];
    for (const face of group) {
      for (const next of neighbors[face]!) {
        if (remaining.delete(next)) group.push(next);
      }
    }
    result.push(group);
  }
  return result;
}

function checkIntersections(faces: Triangle[], defects: Defect[]) {
  for (const a of faces) {
    for (let i = a.face + 1; i < faces.length; i++) {
      if (boxDistanceSquared(a, faces[i]!)) continue;
      if (intersects(a, faces[i]!)) defects.push({ kind: "self-intersection", faces: [a.face, i] });
    }
  }
}

/** Only a single embedded, outward-oriented closed shell gets a mesh volume. */
export function inspectMesh(mesh: Mesh) {
  const faces = triangles(mesh);
  const defects: Defect[] = [];
  const { edges, vertices } = incidence(faces);
  const neighbors = checkEdges(edges, faces.length, defects);
  for (const [vertex, incident] of vertices) {
    if (groups(incident, neighbors).length > 1) {
      defects.push({ kind: "non-manifold-vertex", vertex, faces: incident });
    }
  }
  const ids = faces.map(f => f.face);
  const components = groups(ids, neighbors);
  if (components.length > 1) {
    for (const faces of components) defects.push({ kind: "disconnected", faces });
  }
  checkIntersections(faces, defects);
  const sum = faces.reduce((s, f) => s + dot(f.corners[0]!, f.normal), 0n);
  if (!defects.length && sum <= 0n) defects.push({ kind: "inverted", faces: ids });
  const volumeMm3 = defects.length ? null : Number(sum) / scale ** 3 / 6;
  return {
    ...design, components, defects, volumeMm3,
    volumeErrorMm3: volumeMm3 === null ? null : volumeMm3 * 1e-15,
    sourceErrorMm: mesh.errorMm,
  };
}
