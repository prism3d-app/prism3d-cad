import { cross, dot, roundingMm, scale, sub, triangles, vector, type Mesh, type Vector } from "../analysis/geometry.ts";
import type { Opening, OpeningCheck } from "./contract.ts";

// Work in a right-handed local frame with z measured into the stock. This
// bounded check is for straight recesses on principal-axis seating planes.
function project(point: Vector, origin: Vector, axis: number, sign: bigint): Vector {
  const p = sub(point, origin);
  return [p[(axis + 1) % 3]!, sign * p[(axis + 2) % 3]!, sign * p[axis]!];
}

function flat([x, y]: Vector): Vector {
  return [x, y, 0n];
}

function radius(p: Vector) {
  return Math.sqrt(Number(dot(p, p))) / scale;
}

function edgeRadius(p: Vector, q: Vector) {
  const edge = sub(q, p), length = dot(edge, edge);
  const t = -dot(p, edge);
  if (t <= 0n) return radius(p);
  if (t >= length) return radius(q);
  return Math.sqrt(Number(dot(p, p) - t * t / length)) / scale;
}

// Project whole triangles, not samples or just vertices. For a face that
// straddles the floor, considering its full extent can only reject extra cases.
function projection(points: Vector[]) {
  const xy = points.map(flat);
  const sides = xy.map((p, i) => cross(p, xy[(i + 1) % 3]!)[2]);
  const inside = sides.every(x => x > 0n) || sides.every(x => x < 0n);
  const gap = inside ? 0 : Math.min(...xy.map((p, i) => edgeRadius(p, xy[(i + 1) % 3]!)));
  return { xy, gap };
}

// Only admit rectangular wall panels split along a diagonal. Each vertical
// triangle has exactly one horizontal edge, on either the rim or the floor.
function panel(points: Vector[], xy: Vector[], depth: bigint) {
  if (points.some(p => p[2] !== 0n && p[2] !== depth)) return;
  const i = points.findIndex((p, j) => p[2] === points[(j + 1) % 3]![2]);
  const p = xy[i]!, q = xy[(i + 1) % 3]!, third = xy[(i + 2) % 3]!;
  if (String(third) !== String(p) && String(third) !== String(q)) return;
  // Winding from rim edges. In this frame the inward-facing wall has
  // clockwise rim traversal when seen from positive z.
  const rim = points[i]![2] === 0n;
  return { rim, p, q, key: rim ? `${p}:${q}` : `${q}:${p}` };
}

function winding(p: Vector, q: Vector) {
  const side = cross(p, q)[2];
  if (p[1] <= 0n && q[1] > 0n && side > 0n) return 1;
  if (q[1] <= 0n && p[1] > 0n && side < 0n) return -1;
  return 0;
}

interface Profile {
  rim: Set<string>;
  base: Set<string>;
  next: Map<string, string>;
  turns: number;
  backed: boolean;
  diameter: number;
  limitingFace: number;
}

function addWall(profile: Profile, wall: ReturnType<typeof panel>, maximum: number) {
  if (!wall || Math.max(radius(wall.p), radius(wall.q)) > maximum) return false;
  const keys = wall.rim ? profile.rim : profile.base;
  if (keys.has(wall.key)) return false;
  keys.add(wall.key);
  if (wall.rim) {
    if (profile.next.has(String(wall.p))) return false;
    profile.next.set(String(wall.p), String(wall.q));
    profile.turns += winding(wall.p, wall.q);
  }
  return true;
}

function closed(profile: Profile) {
  if (profile.turns !== -1 || !profile.backed || profile.rim.size !== profile.base.size) return false;
  if (![...profile.rim].every(key => profile.base.has(key))) return false;
  const start = profile.next.keys().next().value!;
  let current = start;
  do {
    const next = profile.next.get(current);
    if (!next) return false;
    profile.next.delete(current);
    current = next;
  } while (current !== start);
  return !profile.next.size;
}

// A side leading away from the floor inside the expected wall could
// signal an extra hole. Require an uninterrupted flat backing.
function backing(profile: Profile, points: Vector[], depth: bigint, gap: number, maximum: number) {
  if (gap > maximum || points.every(p => p[2] > depth)) return true;
  if (!points.every(p => p[2] === depth)) return false;
  if (gap === 0) profile.backed = true;
  return true;
}

function inspectFace(profile: Profile, points: Vector[], depth: bigint, face: number, maximum: number) {
  if (points.some(p => p[2] < 0n)) return false;
  const { xy, gap } = projection(points);
  if (points.every(p => p[2] >= depth)) return backing(profile, points, depth, gap, maximum);
  if (2 * gap < profile.diameter) {
    profile.diameter = 2 * gap;
    profile.limitingFace = face;
  }
  if (gap > maximum || points.every(p => !p[2])) return true;
  return addWall(profile, panel(points, xy, depth), maximum);
}

// Mesh coordinates round absolute planes, not a relative depth. Accept
// that displacement only within independently approved surface error.
function planes(opening: Opening, errorMm: number) {
  const axis = opening.inward.findIndex(x => x !== 0);
  const sign = BigInt(opening.inward[axis]!);
  const seat = opening.mouth[axis]!;
  const floor = seat + opening.inward[axis]! * opening.depthMm;
  const shift = (x: number) => Math.abs(x - Math.fround(x));
  if (Math.max(shift(seat), shift(floor)) > errorMm) return;
  const origin = vector(opening.mouth);
  const [start, end] = vector([Math.fround(seat), Math.fround(floor), 0]);
  origin[axis] = start;
  const depth = sign * (end - start);
  if (depth <= 0n) return;
  return { axis, sign, origin, depth };
}

export function measureOpening(mesh: Mesh, opening: Opening): OpeningCheck | null {
  const frame = planes(opening, mesh.errorMm);
  if (!frame) return null;
  const { axis, sign, origin, depth } = frame;
  const profile: Profile = {
    rim: new Set(), base: new Set(), next: new Map(), turns: 0, backed: false, diameter: Infinity, limitingFace: -1,
  };
  const errorMm = 2 * (mesh.errorMm + roundingMm);
  const allowance = opening.toleranceMm - errorMm;
  const maximum = (opening.diameterMm + allowance) / 2;
  for (const { corners, face } of triangles(mesh)) {
    const points = corners.map(p => project(p, origin, axis, sign));
    if (!inspectFace(profile, points, depth, face, maximum)) return null;
  }
  if (!closed(profile)) return null;
  if (Math.abs(profile.diameter - opening.diameterMm) > allowance) return null;
  return { ...opening, measuredDiameterMm: profile.diameter, errorMm, limitingFace: profile.limitingFace };
}
