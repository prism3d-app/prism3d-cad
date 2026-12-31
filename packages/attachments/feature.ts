import { clearance, distanceToMesh } from "../analysis/distance.ts";
import { design, roundingMm, type Mesh, type Point } from "../analysis/geometry.ts";
import { checkBudget } from "../polygon/region.ts";
import { seat, solid, type Axis } from "./seat.ts";
import type { Attachment, Key } from "./index.ts";

export function positive(...values: number[]) {
  if (!values.every(x => Number.isFinite(x) && x > 0 && x <= 1e6)) throw new RangeError("Invalid dimensions");
}

type Seat = ReturnType<typeof seat>;
type Profile = readonly Point[];

export function opposite({ name, origin, direction: [x, y, z] }: Axis): Axis {
  return { name, origin, direction: [-x, -y, -z] };
}

function rectangle(width: number, height: number, gap: number): Point[] {
  const x = width / 2 + gap, y = height / 2 + gap;
  return [[-x, -y, 0], [x, -y, 0], [x, y, 0], [-x, y, 0]];
}

export function constructKey(mesh: Mesh, options: Key) {
  const { axis, widthMm, heightMm, depthMm, clearanceMm, minWallMm, maxFaces } = options;
  positive(widthMm, heightMm, depthMm, clearanceMm, minWallMm);
  const reserve = clearanceMm + 4 * roundingMm;
  const key = rectangle(widthMm, heightMm, 0), socket = rectangle(widthMm, heightMm, reserve);
  const a = makeFeature(mesh, axis, true, key, depthMm, minWallMm, maxFaces);
  const b = makeFeature(mesh, opposite(axis), true, socket, -depthMm - reserve, minWallMm, maxFaces);
  return { a, b };
}

// For a convex outer loop, connect each edge to the inner vertex supporting
// its outward normal. Fan the intervening inner edges back to the outer corner.
function support(p: Point, q: Point, profile: Profile) {
  let best = Infinity, index = -1;
  profile.forEach(([x, y], i) => {
    const side = (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]);
    if (side < best) {
      best = side;
      index = i;
    }
  });
  if (best <= 0) throw new RangeError("Feature outside seat or intersecting cut");
  return index;
}

function annulus({ loop, stock, basis }: Seat, profile: Profile) {
  const outer = loop.map(i => basis.local(stock.points[i]!));
  const stop = outer.map((p, i) => support(p, outer[(i + 1) % loop.length]!, profile));
  const offset = stock.points.length, indices: number[] = [];
  let remaining = profile.length;
  loop.forEach((p, i) => {
    const next = (i + 1) % loop.length;
    const q = loop[next]!;
    let k = stop[i]!;
    indices.push(p, q, offset + k);
    while (k !== stop[next]) {
      if (--remaining < 0) throw new RangeError("Nonconvex seat");
      const j = (k + 1) % profile.length;
      indices.push(q, offset + j, offset + k);
      k = j;
    }
  });
  if (remaining) throw new RangeError("Ambiguous seat");
  return indices;
}

function featureMesh({ basis }: Seat, profile: Profile, offset: number) {
  const n = profile.length;
  const points = [...profile.map(basis.world), ...profile.map(([x, y]) => basis.world([x, y, offset]))];
  const indices: number[] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    indices.push(i, j, n + j, i, n + j, n + i);
  }
  const sides = { ...design, errorMm: 0, points, indices };
  const closedEnd = [...indices];
  for (let i = 2; i < n; i++) closedEnd.push(n, n + i - 1, n + i);
  return { sides, skin: { ...sides, indices: closedEnd } };
}

export function makeFeature(
  mesh: Mesh, axis: Axis, split: boolean, profile: Profile, offset: number, minWallMm: number, maxFaces: number,
) {
  const cut = seat(mesh, axis, split, maxFaces);
  const { stock, loop } = cut;
  checkBudget(stock.indices.length / 3 + loop.length + 4 * profile.length - 2, maxFaces);
  const ring = annulus(cut, profile);
  const { sides, skin } = featureMesh(cut, profile, offset);
  const indices = [...stock.indices, ...ring, ...skin.indices.map(i => i + stock.points.length)];
  const body = solid({ ...stock, indices, points: [...stock.points, ...skin.points] }, maxFaces);
  // All external faces except the intentionally opened seat. Check the ends
  // too: a cutter can leave a thin floor while retaining a wide rim.
  const gap = clearance(stock, skin);
  const wallLowerMm = gap.distanceMm - gap.errorMm;
  if (wallLowerMm < minWallMm) throw new RangeError("Insufficient remaining wall");
  const radial = distanceToMesh(axis.origin, sides);
  return { body, stock, skin, wallLowerMm, radiusLowerMm: radial.distanceMm - radial.errorMm };
}

export function circle(radius: number, sides: number): Point[] {
  if (!Number.isInteger(sides) || sides < 8 || sides > 128 || sides % 4 !== 0) throw new RangeError("Invalid facet count");
  return Array.from({ length: sides }, (_, i) => {
    const angle = i * 2 * Math.PI / sides;
    return [radius * Math.cos(angle), radius * Math.sin(angle), 0];
  });
}

export function socketRadius(pinRadius: number, allowance: number, sides: number) {
  // A round insert must clear the facets, not just their vertices.
  return (pinRadius + allowance + 4 * roundingMm) / Math.cos(Math.PI / sides);
}

export function constructRound(first: Mesh, second: Mesh, options: Attachment) {
  const { axis, kind, sides, diameterMm, depthMm, clearanceMm, minWallMm, maxFaces } = options;
  positive(diameterMm, depthMm, clearanceMm, minWallMm);
  if (kind !== "magnets" && kind !== "pin") throw new RangeError("Unknown attachment");
  const radius = diameterMm / 2;
  const socket = circle(socketRadius(radius, clearanceMm, sides), sides);
  const pin = kind === "pin";
  const a = makeFeature(first, axis, false, pin ? circle(radius, sides) : socket,
    pin ? depthMm : -depthMm, minWallMm, maxFaces);
  const reserve = pin ? clearanceMm + 4 * roundingMm : 0;
  const b = makeFeature(second, opposite(axis), false, socket, -depthMm - reserve, minWallMm, maxFaces);
  return { a, b };
}
