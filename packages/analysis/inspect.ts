import { design, dot, scale, triangles, type Mesh, type Triangle } from "./geometry.ts";
import { intersects } from "./distance.ts";
import { visitOverlaps } from "./overlap.ts";

export type Defect =
  | { kind: "open-edge" | "non-manifold-edge" | "winding"; edge: [number, number]; faces: number[] }
  | { kind: "non-manifold-vertex"; vertex: number; faces: number[] }
  | { kind: "self-intersection" | "disconnected" | "inverted"; faces: number[] };

interface Incidence {
  edge: [number, number];
  faces: number[];
  balance: number;
}

export interface InspectionMeter {
  projected(pairs: number): void;
  candidate(): void;
  diagnostic(ids: number): void;
  valence(count: number): void;
}

export function incidence(faces: Triangle[], meter?: InspectionMeter) {
  const edges = new Map<string, Incidence>();
  const vertices = new Map<number, number[]>();
  for (const { face, ids } of faces) {
    ids.forEach((from, i) => {
      const to = ids[(i + 1) % 3]!;
      const key = `${Math.min(from, to)}:${Math.max(from, to)}`;
      const entry: Incidence = edges.get(key) ?? { edge: [from, to], faces: [], balance: 0 };
      const incident = vertices.get(from) ?? [];
      meter?.valence(1 + Math.max(incident.length, entry.faces.length));
      entry.balance += from < to ? 1 : -1;
      entry.faces.push(face);
      edges.set(key, entry);
      incident.push(face);
      vertices.set(from, incident);
    });
  }
  return { edges, vertices };
}

type Diagnose = (defect: Defect) => void;

function checkEdges(edges: Map<string, Incidence>, count: number, diagnose: Diagnose) {
  const neighbors = Array.from({ length: count }, () => new Set<number>());
  for (const { edge, faces, balance } of edges.values()) {
    const first = faces[0]!;
    for (const face of faces.slice(1)) {
      neighbors[first]!.add(face);
      neighbors[face]!.add(first);
    }
    if (faces.length === 1) diagnose({ kind: "open-edge", edge, faces });
    else if (faces.length > 2) diagnose({ kind: "non-manifold-edge", edge, faces });
    else if (balance) diagnose({ kind: "winding", edge, faces });
  }
  return neighbors;
}

function connected(id: number, remaining: Set<number>, neighbors: Set<number>[]) {
  const group = [id];
  for (const face of group) {
    for (const next of neighbors[face]!) {
      if (remaining.delete(next)) group.push(next);
    }
  }
  return group;
}

function groups(ids: number[], neighbors: Set<number>[]) {
  const remaining = new Set(ids);
  const result: number[][] = [];
  for (const id of ids) {
    if (remaining.delete(id)) result.push(connected(id, remaining, neighbors));
  }
  return result;
}

function intersections(faces: Triangle[], meter?: InspectionMeter) {
  // Sweep order is spatial. Report only actual defects, in source face order.
  const hits: number[][] = [];
  visitOverlaps(faces, (a, b) => {
    meter?.candidate();
    if (!intersects(a, b)) return;
    meter?.diagnostic(2);
    const first = Math.min(a.face, b.face);
    (hits[first] ??= []).push(Math.max(a.face, b.face));
  }, meter?.projected);
  return hits;
}

function appendHits(hits: number[][], defects: Defect[]) {
  for (const [first, others] of hits.entries()) {
    if (!others) continue;
    for (const second of others.sort((a, b) => a - b)) {
      defects.push({ kind: "self-intersection", faces: [first, second] });
    }
  }
}

function topology(faces: Triangle[], diagnose: Diagnose, meter?: InspectionMeter) {
  const { edges, vertices } = incidence(faces, meter);
  const neighbors = checkEdges(edges, faces.length, diagnose);
  // Restrict the same traversal to one vertex's incident faces to detect a
  // pinched vertex even if the fans connect elsewhere on the surface.
  for (const [vertex, incident] of vertices) {
    if (groups(incident, neighbors).length > 1) {
      diagnose({ kind: "non-manifold-vertex", vertex, faces: incident });
    }
  }
  const components = groups(faces.map(f => f.face), neighbors);
  if (components.length > 1) {
    for (const group of components) diagnose({ kind: "disconnected", faces: group });
  }
  return components;
}

/** Only a single embedded, outward-oriented closed shell gets a mesh volume. */
export function inspectMesh(mesh: Mesh) {
  return inspectFaces(triangles(mesh), mesh.errorMm);
}

export function inspectFaces(faces: Triangle[], sourceErrorMm: number, meter?: InspectionMeter) {
  const defects: Defect[] = [];
  const diagnose = (defect: Defect) => {
    meter?.diagnostic(defect.faces.length + ("edge" in defect ? 2 : "vertex" in defect ? 1 : 0));
    defects.push(defect);
  };
  // Reject a crowded projection before building adjacency. Preserve the
  // original diagnostic order, charging each hit once before staging.
  const hits = intersections(faces, meter);
  const components = topology(faces, diagnose, meter);
  appendHits(hits, defects);
  const sum = faces.reduce((s, f) => s + dot(f.corners[0]!, f.normal), 0n);
  if (!defects.length && sum <= 0n) diagnose({ kind: "inverted", faces: components[0]! });
  const volumeMm3 = defects.length ? null : Number(sum) / scale ** 3 / 6;
  return {
    ...design, components, defects, volumeMm3,
    volumeErrorMm3: volumeMm3 === null ? null : volumeMm3 * 1e-15,
    sourceErrorMm,
  };
}
