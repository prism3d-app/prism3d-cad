import { dot, triangle, vector, type Mesh, type Point, type Triangle, type Vector } from "../analysis/geometry.ts";
import { Exhausted, inspectionLimits } from "../analysis/packed.ts";
import { areaThreshold, centroid, fanDeviation } from "../polygon/detail.ts";
import { LineageError, type FanEdit, type PackedEdit } from "./job.ts";
import type { Surface } from "./local.ts";
import { SculptError } from "./stroke.ts";

export interface Fan {
  slot: number;
  tail: [number, number];
  rim: [number, number, number];
  centre: number;
  point: Point;
  weight: number;
}

export function rounded(point: Point): Point {
  const xyz = (x: number) => Math.fround(x) + 0;
  return [xyz(point[0]), xyz(point[1]), xyz(point[2])];
}

function mean(weights: number[], [a, b, c]: Fan["rim"]) {
  return Math.fround((weights[a]! + weights[b]! + weights[c]!) / 3);
}

function split(source: Surface, selection: readonly number[], detail: FanEdit, stars: Triangle[][]) {
  const threshold = detail.kind === "adaptive" ? areaThreshold(detail.splitAboveMm2) : 0n;
  const valence = new Map<number, number>();
  const fans: Fan[] = [];
  for (const slot of selection) {
    const { normal, ids } = source.faces[slot]!;
    if (dot(normal, normal) <= threshold) continue;
    const rim = ids as Fan["rim"];
    for (const id of rim) {
      const updated = (valence.get(id) ?? stars[id]!.length) + 1;
      if (updated > inspectionLimits.valence) throw new Exhausted("valence");
      valence.set(id, updated);
    }
    const centre = source.mesh.points.length + fans.length;
    const tail = source.faces.length + 2 * fans.length;
    const point = rounded(centroid(source.mesh.points, ...rim));
    fans.push({ slot, tail: [tail, tail + 1], rim, centre, point, weight: mean(source.weights, rim) });
  }
  return fans;
}

function inverse(source: Surface, slot: number, centre: number, tail: number, incident: Triangle[]) {
  const [a, b, id] = source.faces[slot]!.ids as Fan["rim"];
  const [from, c, next] = source.faces[tail]!.ids as Fan["rim"];
  const [to, end, last] = source.faces[tail + 1]!.ids as Fan["rim"];
  if (incident.length !== 3 || ![id, next, last].every(v => v === centre)) throw new LineageError();
  if (b !== from || c !== to || a !== end) throw new LineageError();
  const rim: Fan["rim"] = [a, b, c];
  const weight = source.weights[centre]!;
  if (weight !== mean(source.weights, rim)) throw new SculptError("mask");
  return { slot, tail: [tail, tail + 1], rim, centre, weight, point: source.mesh.points[centre]! } satisfies Fan;
}

function simplify(source: Surface, selection: readonly number[], centres: readonly number[], stars: Triangle[][]) {
  const first = source.mesh.points.length - centres.length;
  const tail = source.faces.length - 2 * centres.length;
  if (first < 4 || selection[selection.length - 1]! >= tail) throw new LineageError();
  return selection.map((slot, i) => {
    if (centres[i] !== first + i) throw new LineageError();
    const fan = inverse(source, slot, first + i, tail + 2 * i, stars[first + i]!);
    // The whole source star was checked above, not just the requested IDs.
    if (fan.rim.some(id => id >= first)) throw new LineageError();
    return fan;
  });
}

function childFaces(fan: Fan, vectors: Map<number, Vector>) {
  const { slot, tail, centre, rim: [a, b, c] } = fan;
  function child(face: number, x: number, y: number) {
    return triangle([vectors.get(x)!, vectors.get(y)!, vectors.get(centre)!], [x, y, centre], face);
  }
  return [child(slot, a, b), child(tail[0], b, c), child(tail[1], c, a)];
}

function planSelection(source: Surface, request: PackedEdit, detail: FanEdit, stars: Triangle[][]) {
  const collapse = detail.kind === "simplify";
  const fans = collapse ? simplify(source, request.faces, detail.centres, stars)
    : split(source, request.faces, detail, stars);
  if (!fans.length && !("stroke" in request)) throw new SculptError("empty");
  return { collapse, fans };
}

export function planFans(source: Surface, request: PackedEdit, detail: FanEdit, stars: Triangle[][]) {
  const { collapse, fans } = planSelection(source, request, detail, stars);
  const removed = new Set<Triangle>();
  const vectors = new Map<number, Vector>();
  const replacements: Triangle[] = [];
  let deviationUpperMm = 0;
  for (const fan of fans) {
    const deviation = fanDeviation(source.mesh, fan.rim, fan.point);
    if (deviation > detail.maxDeviationMm) throw new SculptError("budget");
    deviationUpperMm = Math.max(deviation, deviationUpperMm);
    for (const id of collapse ? [fan.slot, ...fan.tail] : [fan.slot]) {
      const old = source.faces[id]!;
      removed.add(old);
      old.ids.forEach((v, i) => vectors.set(v, old.corners[i]!));
    }
    if (collapse) replacements.push(triangle(fan.rim.map(id => vectors.get(id)!), fan.rim, fan.slot));
    else {
      vectors.set(fan.centre, vector(fan.point));
      replacements.push(...childFaces(fan, vectors));
    }
  }
  return { collapse, fans, removed, replacements, deviationUpperMm };
}

export type Plan = ReturnType<typeof planFans>;

export function extrema(mesh: Mesh) {
  return [0, 1, 2].map(axis => mesh.points.map((_, id) => id)
    .sort((a, b) => mesh.points[a]![axis]! - mesh.points[b]![axis]!));
}

// At most one step per replaced/removed point plus one unaffected
// extremum per axis. No scan of the exterior for each local alternative.
export function dimensions(mesh: Mesh, order: number[][], length: number, edits: Map<number, Point>) {
  function end(axis: number, direction: 1 | -1) {
    const ids = order[axis]!;
    let i = direction === 1 ? 0 : ids.length - 1;
    while (i >= 0 && i < ids.length && (ids[i]! >= length || edits.has(ids[i]!))) i += direction;
    const select = direction === 1 ? Math.min : Math.max;
    let value = mesh.points[ids[i]!]?.[axis] ?? direction * Infinity;
    for (const point of edits.values()) value = select(value, point[axis]!);
    return value;
  }
  return { minMm: [0, 1, 2].map(i => end(i, 1)), maxMm: [0, 1, 2].map(i => end(i, -1)) };
}
