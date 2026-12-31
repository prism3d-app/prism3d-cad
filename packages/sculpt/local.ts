import {
  dot, roundingMm, scale, sub, triangle, vector, type Mesh, type Point, type Triangle, type Vector,
} from "../analysis/geometry.ts";
import { intersects } from "../analysis/distance.ts";
import { visitOverlaps } from "../analysis/overlap.ts";
import { boxTargets, index } from "../analysis/spatial.ts";
import { displaceAll, move, vertexStars } from "./displace.ts";
import { requestedDetail, type Charge, type PackedEdit, type Prepared, type StrokeRequest } from "./job.ts";
import { dimensions, extrema, planFans, rounded, type Plan } from "./fans.ts";
import { checkedStroke, SculptError } from "./stroke.ts";

export interface Surface {
  mesh: Mesh;
  faces: Triangle[];
  weights: number[];
}

type Position = { vertex: number; point: Point };

// Quantize before checking displacement, handedness or contact. An edit
// never needs to encode a negative zero on the JSON wire.
function stored(vertex: number, old: Point, proposed: Point, maxMove: bigint): Position | undefined {
  const point = rounded(proposed);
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

function neighborhood(source: Surface) {
  const incident = vertexStars(source.faces);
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
    const point = move({ point: i => mesh.points[i]!, id, star }, stroke, weights[id]!);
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

function validate(source: Neighborhood, faces: Triangle[], changed: Set<Triangle>, charge: Charge) {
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

function localFanMotion(source: Neighborhood, plan: Plan, request: StrokeRequest, maxMove: bigint) {
  const selected = new Set(request.faces);
  const active = request.faces.map(id => source.faces[id]!).filter(f => !plan.removed.has(f));
  active.push(...plan.replacements);
  active.sort((a, b) => a.face - b.face);
  const stars = new Map<number, Triangle[]>();
  for (const face of active) {
    for (const id of face.ids) {
      if (!stars.has(id)) stars.set(id, []);
      stars.get(id)!.push(face);
    }
  }
  const point = (id: number) => source.mesh.points[id] ?? plan.fans[id - source.mesh.points.length]!.point;
  const stroke = checkedStroke(request.stroke);
  const positions: Position[] = [];
  for (const id of [...stars.keys()].sort((a, b) => a - b)) {
    if (source.incident[id]?.some(f => !selected.has(f.face))) continue;
    const mask = source.weights[id] ?? plan.fans[id - source.weights.length]!.weight;
    const next = move({ point, id, star: stars.get(id)! }, stroke, mask);
    const edit = stored(id, point(id), next, maxMove);
    if (edit) positions.push(edit);
  }
  return positions;
}

function coldFanMotion(source: Surface, plan: Plan, request: StrokeRequest, maxMove: bigint) {
  const faces = [...source.faces];
  const active = new Set(request.faces);
  for (const face of plan.replacements) {
    faces[face.face] = face;
    active.add(face.face);
  }
  const points = source.mesh.points.concat(plan.fans.map(f => f.point));
  const weights = source.weights.concat(plan.fans.map(f => f.weight));
  const next = displaceAll({ ...source.mesh, points }, faces, active, weights, checkedStroke(request.stroke));
  const positions: Position[] = [];
  next.forEach((p, id) => {
    if (p === points[id]) return;
    const edit = stored(id, points[id]!, p, maxMove);
    if (edit) positions.push(edit);
  });
  return positions;
}

function movedFaces(source: Surface, plan: Plan, request: PackedEdit, positions: Position[]) {
  const moved = new Map(positions.map(({ vertex, point }) => [vertex, vector(point)]));
  const faces = [...plan.replacements];
  for (const id of request.faces) {
    const face = source.faces[id]!;
    if (!plan.removed.has(face) && face.ids.some(v => moved.has(v))) {
      plan.removed.add(face);
      faces.push(face);
    }
  }
  return faces.map(face => {
    const corners = face.ids.map((v, i) => moved.get(v) ?? face.corners[i]!);
    const next = triangle(corners, face.ids, face.face);
    if (dot(face.normal, next.normal) <= 0n) throw new SculptError("surface");
    return next;
  });
}

function movement(source: Surface, plan: Plan, positions: Position[]) {
  let max = 0n;
  for (const { vertex, point } of positions) {
    const old = source.mesh.points[vertex] ?? plan.fans[vertex - source.mesh.points.length]!.point;
    const delta = sub(vector(point), vector(old));
    const squared = dot(delta, delta);
    if (squared > max) max = squared;
  }
  return max ? Math.sqrt(Number(max)) / scale + roundingMm : 0;
}

function fanPatch(source: Surface, request: PackedEdit, plan: Plan, positions: Position[], order: number[][]) {
  const before = { vertices: source.mesh.points.length, faces: source.faces.length };
  const change = plan.fans.length * (plan.collapse ? -1 : 1);
  const after = { vertices: before.vertices + change, faces: before.faces + change * 2 };
  const edits = new Map<number, Point>();
  if (!plan.collapse) for (const fan of plan.fans) edits.set(fan.centre, fan.point);
  for (const edit of positions) edits.set(edit.vertex, edit.point);
  const motionUpperMm = movement(source, plan, positions);
  const affectedFaces = [...plan.removed].map(f => f.face).sort((a, b) => a - b);
  const affectedAfter = affectedFaces.filter(id => id < after.faces);
  for (let id = before.faces; id < after.faces; id++) affectedAfter.push(id);
  // One write per ID: centres appended by a stroke carry their final
  // position, never an append plus a second out-of-frame replacement.
  const fans = plan.fans.map(fan => ({ ...fan, point: edits.get(fan.centre) ?? fan.point }));
  return {
    request, positions: positions.filter(p => p.vertex < before.vertices), before, after, affectedFaces, affectedAfter, fans,
    correspondence: plan.collapse ? "collapse" as const : "split" as const,
    sizeBefore: dimensions(source.mesh, order, before.vertices, new Map()),
    sizeAfter: dimensions(source.mesh, order, after.vertices, edits),
    refinementUpperMm: plan.deviationUpperMm, motionUpperMm, deviationUpperMm: plan.deviationUpperMm + motionUpperMm,
  };
}

function detailPatch(
  source: Surface, request: PackedEdit, job: Prepared, order: number[][], local?: Neighborhood,
) {
  const stars = local?.incident ?? vertexStars(source.faces);
  const plan = planFans(source, request, requestedDetail(request)!, stars);
  let positions: Position[] = [];
  if ("stroke" in request) {
    positions = local ? localFanMotion(local, plan, request, job.maxMove)
      : coldFanMotion(source, plan, request, job.maxMove);
    if (!positions.length) throw new SculptError("empty");
  }
  const faces = movedFaces(source, plan, request, positions);
  if (local) {
    let volume = local.volume6;
    for (const f of plan.removed) volume -= dot(f.corners[0]!, f.normal);
    for (const f of faces) volume += dot(f.corners[0]!, f.normal);
    if (volume <= 0n) throw new SculptError("surface");
    validate(local, faces, plan.removed, job.charge);
  }
  return fanPatch(source, request, plan, positions, order);
}

export function previews(source: Surface, job: Prepared) {
  const start = performance.now();
  const prepared = neighborhood(source);
  const order = job.alternatives.some(requestedDetail) ? extrema(source.mesh) : [];
  const ready = performance.now();
  const patches = job.alternatives.map(request => {
    if ("detail" in request || request.stroke.detail) return detailPatch(source, request, job, order, prepared);
    const positions = localPositions(prepared, request, job.maxMove);
    const { faces, changed } = replacements(prepared, positions);
    return patch(source, request, positions, validate(prepared, faces, changed, job.charge));
  });
  return { patches, indexMs: ready - start, editMs: performance.now() - ready };
}

// A cold rebuild independently visits the entire original surface and
// derives affected IDs from the actual changes, never from a client patch.
export function rebuild(source: Surface, job: Prepared) {
  const request = job.alternatives[0]!;
  if ("detail" in request || request.stroke.detail) return detailPatch(source, request, job, extrema(source.mesh));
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
