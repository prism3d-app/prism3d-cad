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

// Row hi has hi + 1 slots for lo = 0..hi. Even the last row at the
// packed vertex ceiling (60,000) fits exactly, without bitwise truncation.
export function edgeKey(a: number, b: number) {
  const hi = Math.max(a, b);
  return hi * (hi + 1) / 2 + Math.min(a, b);
}

export function incidence(faces: Triangle[], meter?: InspectionMeter) {
  const edges = new Map<number, Incidence>();
  const vertices = new Map<number, number[]>();
  for (const { face, ids } of faces) {
    for (let i = 0; i < 3; i++) {
      const from = ids[i]!, to = ids[(i + 1) % 3]!;
      const key = edgeKey(from, to);
      const entry = edges.get(key), incident = vertices.get(from);
      meter?.valence(1 + Math.max(incident?.length ?? 0, entry?.faces.length ?? 0));
      const direction = from < to ? 1 : -1;
      if (entry) {
        entry.balance += direction;
        entry.faces.push(face);
      } else {
        edges.set(key, { edge: [from, to], faces: [face], balance: direction });
      }
      if (incident) incident.push(face);
      else vertices.set(from, [face]);
    }
  }
  return { edges, vertices };
}

type Diagnose = (defect: Defect) => void;

// Count links at face + 1 so the prefix sum starts at zero. An
// over-subscribed edge links its first face to the others, never all pairs.
function neighborOffsets(edges: Map<number, Incidence>, count: number, diagnose: Diagnose) {
  const offsets = new Uint32Array(count + 1);
  for (const { edge, faces, balance } of edges.values()) {
    if (faces.length === 1) diagnose({ kind: "open-edge", edge, faces });
    else if (faces.length > 2) diagnose({ kind: "non-manifold-edge", edge, faces });
    else if (balance) diagnose({ kind: "winding", edge, faces });
    offsets[faces[0]! + 1]! += faces.length - 1;
    for (let i = 1; i < faces.length; i++) offsets[faces[i]! + 1]! += 1;
  }
  for (let i = 0; i < count; i++) offsets[i + 1]! += offsets[i]!;
  return offsets;
}

function checkEdges(edges: Map<number, Incidence>, count: number, diagnose: Diagnose) {
  const offsets = neighborOffsets(edges, count, diagnose);
  const links = new Uint32Array(offsets[count]!);
  const next = offsets.slice();
  // Fill in first-seen edge order to preserve breadth-first report order.
  for (const { faces } of edges.values()) {
    const first = faces[0]!;
    for (let i = 1; i < faces.length; i++) {
      const face = faces[i]!;
      links[next[first]!] = face;
      links[next[face]!] = first;
      next[first]! += 1;
      next[face]! += 1;
    }
  }
  return { offsets, links };
}

type Neighbors = ReturnType<typeof checkEdges>;

function connected(id: number, remaining: Uint8Array, { offsets, links }: Neighbors) {
  const group = [id];
  remaining[id] = 0;
  for (const face of group) {
    for (let i = offsets[face]!; i < offsets[face + 1]!; i++) {
      const next = links[i]!;
      if (!remaining[next]) continue;
      remaining[next] = 0;
      group.push(next);
    }
  }
  return group;
}

// Mark just this fan (or the entire mesh), then consume every mark.
// Repeated links from coincident faces cannot enqueue a face twice.
function groups(ids: number[], neighbors: Neighbors, remaining: Uint8Array) {
  for (const id of ids) remaining[id] = 1;
  const result: number[][] = [];
  for (const id of ids) {
    if (remaining[id]) result.push(connected(id, remaining, neighbors));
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
  const remaining = new Uint8Array(faces.length);
  // Restrict the same traversal to one vertex's incident faces to detect a
  // pinched vertex even if the fans connect elsewhere on the surface.
  for (const [vertex, incident] of vertices) {
    if (groups(incident, neighbors, remaining).length > 1) {
      diagnose({ kind: "non-manifold-vertex", vertex, faces: incident });
    }
  }
  const components = groups(faces.map(f => f.face), neighbors, remaining);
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
