import {
  dot, sub, triangle, vector, type Mesh, type Point, type Triangle, type Vector,
} from "../analysis/geometry.ts";
import { intersects } from "../analysis/distance.ts";
import { visitOverlaps } from "../analysis/overlap.ts";
import { boxTargets, index } from "../analysis/spatial.ts";
import { displaceAll, move } from "./displace.ts";
import type { Charge, Prepared, StrokeRequest } from "./job.ts";
import { checkedStroke, SculptError } from "./stroke.ts";

interface Surface {
  mesh: Mesh;
  faces: Triangle[];
  weights: number[];
}

type Position = { vertex: number; point: Point };

// Quantize before checking displacement, handedness or contact. An edit
// never needs to encode a negative zero on the JSON wire.
function stored(vertex: number, old: Point, proposed: Point, maxMove: bigint): Position | undefined {
  const xyz = (x: number) => Math.fround(x) + 0;
  const point: Point = [xyz(proposed[0]), xyz(proposed[1]), xyz(proposed[2])];
  const delta = sub(vector(point), vector(old));
  const squared = dot(delta, delta);
  if (squared > maxMove * maxMove) throw new SculptError("budget");
  return squared ? { vertex, point } : undefined;
}

function patch(source: Surface, request: StrokeRequest, positions: Position[], affectedFaces: number[]) {
  if (!positions.length) throw new SculptError("empty");
  const counts = { vertices: source.mesh.points.length, faces: source.faces.length };
  return { request, before: counts, after: counts, positions, affectedFaces, correspondence: "identity" as const };
}

function stars(faces: Triangle[]) {
  const incidence: Triangle[][] = [];
  for (const face of faces) {
    for (const id of face.ids) (incidence[id] ??= []).push(face);
  }
  return incidence;
}

function neighborhood(source: Surface) {
  const incident = stars(source.faces);
  const tree = index(source.faces);
  const volume6 = source.faces.reduce((sum, face) => sum + dot(face.corners[0]!, face.normal), 0n);
  return { ...source, incident, tree, volume6 };
}
type Neighborhood = ReturnType<typeof neighborhood>;

function localPositions(source: Neighborhood, request: StrokeRequest, maxMove: bigint) {
  const { mesh, weights, faces, incident } = source;
  const active = new Set(request.faces);
  const ids = new Set(request.faces.flatMap(id => faces[id]!.ids));
  const stroke = checkedStroke(request.stroke);
  const positions: Position[] = [];
  for (const id of [...ids].sort((a, b) => a - b)) {
    const star = incident[id]!;
    if (weights[id] === 1 || !star.every(f => active.has(f.face))) continue;
    const point = move({ mesh, id, star }, stroke, weights[id]!);
    const edit = stored(id, mesh.points[id]!, point, maxMove);
    if (edit) positions.push(edit);
  }
  return positions;
}

function replacements(source: Neighborhood, positions: Position[]) {
  const moved = new Map<number, Vector>();
  const changed = new Set<Triangle>();
  for (const { vertex, point } of positions) {
    moved.set(vertex, vector(point));
    for (const f of source.incident[vertex]!) changed.add(f);
  }
  // Shared vector identity is significant to exact intersection tests.
  const faces: Triangle[] = [];
  let volume6 = source.volume6;
  for (const old of changed) {
    const corners = old.ids.map((id, i) => moved.get(id) ?? old.corners[i]!);
    const next = triangle(corners, old.ids, old.face);
    if (dot(old.normal, next.normal) <= 0n) throw new SculptError("surface");
    volume6 += dot(corners[0]!, next.normal) - dot(old.corners[0]!, old.normal);
    faces.push(next);
  }
  if (volume6 <= 0n) throw new SculptError("surface");
  return { changed, faces };
}

function validate(source: Neighborhood, positions: Position[], charge: Charge) {
  const { faces, changed } = replacements(source, positions);
  // The original shell is valid. Only new/new and new/unchanged pairs
  // can introduce a defect. Never consult the stale bounds of a moved face.
  visitOverlaps(faces, (a, b) => {
    if (intersects(a, b)) throw new SculptError("surface");
  }, pairs => charge("candidates", pairs));
  for (const face of faces) {
    for (const other of boxTargets(source.tree, face, charge)) {
      if (!changed.has(other) && intersects(face, other)) throw new SculptError("surface");
    }
  }
  return faces.map(f => f.face).sort((a, b) => a - b);
}

export function previews(source: Surface, job: Prepared) {
  const prepared = neighborhood(source);
  return job.alternatives.map(request => {
    const positions = localPositions(prepared, request, job.maxMove);
    return patch(source, request, positions, validate(prepared, positions, job.charge));
  });
}

// A cold rebuild independently visits the entire original surface and
// derives affected IDs from the actual changes, never from a client patch.
export function rebuild(source: Surface, job: Prepared) {
  const request = job.alternatives[0]!;
  const { mesh, faces, weights } = source;
  const points = displaceAll(mesh, faces, new Set(request.faces), weights, checkedStroke(request.stroke));
  const positions: Position[] = [];
  const changed = new Set<number>();
  points.forEach((point, id) => {
    if (point === mesh.points[id]) return;
    const edit = stored(id, mesh.points[id]!, point, job.maxMove);
    if (!edit) return;
    changed.add(id);
    positions.push(edit);
  });
  const affected = faces.filter(f => f.ids.some(id => changed.has(id)));
  return patch(source, request, positions, affected.map(f => f.face));
}
