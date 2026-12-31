import { fields } from "./protocol";
import { leftDistance, type Point, type Profile } from "./profile-wire";

export interface Contour {
  readonly id: string;
  readonly points: readonly (readonly [number, number])[];
}

type Segment = { a: Point; b: Point; vertical: boolean };
export type Loop = { edges: Segment[]; area: number };

export function coordinate(value: unknown): value is number {
  return typeof value === "number" && Math.abs(value) <= 1000;
}

function pointsValid(points: unknown): points is Contour["points"] {
  return Array.isArray(points) && points.length >= 4 && points.length <= 32
    && points.every(p => Array.isArray(p) && p.length === 2 && p.every(coordinate));
}

export function contours(value: unknown, ids: readonly string[]): value is Contour[] {
  return Array.isArray(value) && value.length === ids.length && value.every((loop, i) =>
    fields(loop, ["id", "points"]) && loop["id"] === ids[i] && pointsValid(loop["points"]));
}

function intervalGap(a: number, b: number, c: number, d: number) {
  return Math.max(0, Math.min(a, b) - Math.max(c, d), Math.min(c, d) - Math.max(a, b));
}

// For axis-aligned segments the boxes ARE the segments. This catches
// crossings, endpoint contact and collinear overlap as well as narrow gaps.
function gap({ a, b }: Segment, { a: c, b: d }: Segment) {
  return Math.hypot(intervalGap(a.x, b.x, c.x, d.x), intervalGap(a.y, b.y, c.y, d.y));
}

function clear(edges: Segment[], min: number) {
  for (const [i, e] of edges.entries()) {
    if (e.vertical === edges[(i + 1) % edges.length]!.vertical) return false;
    if (!(Math.hypot(e.a.x - e.b.x, e.a.y - e.b.y) > min)) return false;
    for (let j = i + 2; j < edges.length; ++j) {
      if (i === 0 && j === edges.length - 1) continue;
      if (gap(e, edges[j]!) <= min) return false;
    }
  }
  return true;
}

export function loop(contour: Contour, profile: Profile, offset: Point, min: number) {
  const points = contour.points.map(([x, y]) => ({ x: x + offset.x, y: y + offset.y, z: offset.z }));
  if (points.some(p => profile.edges.some(e => leftDistance(e, p) <= min))) return;
  let area = 0;
  const edges: Segment[] = [];
  for (const [i, a] of points.entries()) {
    const b = points[(i + 1) % points.length]!;
    // Check the authored axes too: translation must not make a tiny
    // diagonal look vertical by rounding away its X component.
    const [x, y] = contour.points[i]!, next = contour.points[(i + 1) % points.length]!;
    const vertical = x === next[0];
    if (!vertical && y !== next[1]) return;
    edges.push({ a, b, vertical });
    area += (a.x - offset.x) * (b.y - a.y);
  }
  return clear(edges, min) ? { edges, area } : undefined;
}

export function nested(outer: Loop, inner: Loop, min: number) {
  if (!(inner.area < 0 && outer.area + inner.area > 0)) return false;
  if (inner.edges.some(e => outer.edges.some(f => gap(e, f) <= min))) return false;
  // Disjoint simple loops: one inside witness suffices. Half-open ray
  // crossings count a shared vertex only once.
  const p = inner.edges[0]!.a;
  const hits = outer.edges.filter(({ a, b, vertical }) =>
    vertical && a.x > p.x && (a.y > p.y) !== (b.y > p.y));
  return hits.length % 2 === 1;
}
