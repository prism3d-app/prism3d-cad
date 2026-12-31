import {
  boxDistanceSquared, cross, design, dot, roundingMm, scale, sub, triangles, vector,
  type Edge, type Mesh, type Point, type Triangle, type Vector,
} from "./geometry.ts";

// Squared lengths are ratios in grid units. Compare before rounding, including
// for a nearest-face selection or an exact intersection test.
export interface Squared {
  n: bigint;
  d: bigint;
}
const zero = { n: 0n, d: 1n };

export function nearer(a: Squared, b: Squared) {
  return a.n * b.d < b.n * a.d;
}

export function preferred(a: Squared, id: number, b: Squared, previous: number) {
  return nearer(a, b) || (id < previous && !nearer(b, a));
}

export function lengthMm({ n, d }: Squared) {
  return Math.sqrt(Number(n / d)) / scale;
}

function planeHeight(p: Vector, face: Triangle) {
  return dot(face.normal, sub(p, face.corners[0]!));
}

function insideProjection(p: Vector, face: Triangle) {
  return face.edges.every(edge => dot(edge.inward, sub(p, edge.start)) >= 0n);
}

function pointEdge(p: Vector, { start, end, direction }: Edge): Squared {
  const offset = sub(p, start);
  const t = dot(offset, direction), d = dot(direction, direction);
  if (t > 0n && t < d) return { n: dot(offset, offset) * d - t * t, d };
  const delta = t <= 0n ? offset : sub(p, end);
  return { n: dot(delta, delta), d: 1n };
}

export function pointFace(p: Vector, face: Triangle): Squared {
  if (insideProjection(p, face)) {
    const height = planeHeight(p, face);
    return { n: height * height, d: dot(face.normal, face.normal) };
  }
  return face.edges.map(edge => pointEdge(p, edge)).reduce((a, b) => nearer(a, b) ? a : b);
}

// Closest points strictly inside both edges. Parallel edges and clamped
// endpoints are already covered by the vertex-to-face distances.
function skew(a: Edge, b: Edge): Squared | undefined {
  const normal = cross(a.direction, b.direction);
  const d = dot(normal, normal);
  if (!d) return;
  const offset = sub(b.start, a.start);
  const s = dot(cross(offset, b.direction), normal);
  const t = dot(cross(offset, a.direction), normal);
  if (s <= 0n || s >= d || t <= 0n || t >= d) return;
  const h = dot(offset, normal);
  return { n: h * h, d };
}

function pierces(edge: Edge, face: Triangle, a = planeHeight(edge.start, face), b = planeHeight(edge.end, face)) {
  if (a === 0n || b === 0n || (a > 0n) === (b > 0n)) return false;
  // Test the plane crossing against all three inward half-spaces without
  // dividing. Both interpolation weights are positive.
  return face.edges.every(({ start, inward }) => {
    const u = dot(inward, sub(edge.start, start)), v = dot(inward, sub(edge.end, start));
    return a > 0n ? a * v >= b * u : b * u >= a * v;
  });
}

function directedContact(a: Triangle, b: Triangle, heights: bigint[]) {
  // A corner can touch only in the plane. Reuse its signed height for
  // both incident edges instead of computing distances to the triangle.
  return a.corners.some((p, i) => heights[i] === 0n && !b.corners.includes(p) && insideProjection(p, b))
    || a.edges.some((edge, i) => pierces(edge, b, heights[i]!, heights[(i + 1) % 3]!));
}

// Signed height is affine. If all non-shared corners lie strictly on one
// side, only the shared vertex or edge can touch the plane. Shared means
// the same indexed vector, never a different vertex at equal coordinates.
function sectionHeights(a: Triangle, plane: Triangle) {
  const heights = [0n, 0n, 0n];
  let positive = false, negative = false, unsharedOnPlane = false;
  for (let i = 0; i < 3; i++) {
    const p = a.corners[i]!;
    if (plane.corners.includes(p)) continue;
    const h = planeHeight(p, plane);
    heights[i] = h;
    if (h > 0n) positive = true;
    else if (h < 0n) negative = true;
    else unsharedOnPlane = true;
  }
  // A duplicate has neither sign and must reach the coplanar check.
  if (!unsharedOnPlane && positive !== negative) return;
  return heights;
}

// At a shared corner let u,v point to the next two corners in winding
// order. The other normal crossed with this normal is h(v)u - h(u)v.
// After separation, for distinct planes the coefficients have the same
// weak sign and at least one is nonzero. Which ray enters this triangle?
function positiveRay(heights: bigint[], corner: number) {
  return heights[(corner + 2) % 3]! > 0n || heights[(corner + 1) % 3]! < 0n;
}

// A strict edge crossing not already caught by a plane piercing needs
// both edges in both planes. Two nonparallel such edges imply one plane.
function coplanarOverlap(a: Triangle, b: Triangle) {
  return a.corners.every(p => b.corners.includes(p))
    || a.edges.some(e => b.edges.some(f => skew(e, f)?.n === 0n));
}

export function intersects(a: Triangle, b: Triangle) {
  const ab = sectionHeights(a, b);
  if (!ab) return false;
  const ba = sectionHeights(b, a);
  if (!ba) return false;
  const coplanar = ab.every(h => h === 0n);
  if (!coplanar) {
    // A shared edge would already have separated. Swapping the two
    // normals reverses the line, so opposite signs mean the same ray.
    const i = a.corners.findIndex(p => b.corners.includes(p));
    if (i >= 0) return positiveRay(ab, i) !== positiveRay(ba, b.corners.indexOf(a.corners[i]!));
  }
  return directedContact(a, b, ab) || directedContact(b, a, ba)
    || (coplanar && coplanarOverlap(a, b));
}

export function faceGap(a: Triangle, b: Triangle) {
  if (a.edges.some(e => pierces(e, b)) || b.edges.some(e => pierces(e, a))) return zero;
  const candidates = [...a.corners.map(p => pointFace(p, b)), ...b.corners.map(p => pointFace(p, a))];
  for (const e of a.edges) {
    for (const f of b.edges) {
      const gap = skew(e, f);
      if (gap) candidates.push(gap);
    }
  }
  return candidates.reduce((x, y) => nearer(x, y) ? x : y);
}

function nearest(p: Vector, faces: Triangle[]) {
  let face = 0, best = pointFace(p, faces[0]!);
  for (let i = 1; i < faces.length; i++) {
    const gap = pointFace(p, faces[i]!);
    if (nearer(gap, best)) {
      best = gap;
      face = i;
    }
  }
  return { face, distanceMm: lengthMm(best) };
}

/** Unsigned distance from a design point to a surface, including face interiors. */
export function distanceToMesh(point: Point, mesh: Mesh) {
  return { ...design, ...nearest(vector(point), triangles(mesh)), errorMm: mesh.errorMm + roundingMm };
}

/** Minimum boundary separation, not a signed test for solid containment. */
export function clearance(a: Mesh, b: Mesh) {
  const left = triangles(a), right = triangles(b);
  let best = faceGap(left[0]!, right[0]!);
  let faceA = 0, faceB = 0;
  search: for (const x of left) {
    for (const y of right) {
      if (boxDistanceSquared(x, y) * best.d >= best.n) continue;
      const gap = faceGap(x, y);
      if (nearer(gap, best)) {
        best = gap;
        faceA = x.face;
        faceB = y.face;
      }
      if (!best.n) break search;
    }
  }
  return { ...design, faceA, faceB, distanceMm: lengthMm(best), errorMm: a.errorMm + b.errorMm + roundingMm };
}

/** Directed unsigned surface deviation. Repeat with operands reversed for omissions. */
export function deviation(candidate: Mesh, reference: Mesh) {
  const faces = triangles(candidate), target = triangles(reference);
  const errorMm = candidate.errorMm + reference.errorMm + roundingMm;
  const points = candidate.points.map(vector);
  const closest = new Map<number, { face: number; gap: Squared }>();
  const ceilings = faces.map(() => Infinity);
  for (const triangle of target) {
    const distances = points.map((p, vertex) => {
      const gap = pointFace(p, triangle), old = closest.get(vertex);
      if (!old || nearer(gap, old.gap)) closest.set(vertex, { face: triangle.face, gap });
      return lengthMm(gap);
    });
    // Distance to ONE convex target triangle is convex over the candidate
    // face. Its vertex maximum bounds even an unsampled bridge across a hole.
    for (const { ids, face } of faces) {
      const maximum = Math.max(...ids.map(i => distances[i]!));
      ceilings[face] = Math.min(ceilings[face]!, maximum);
    }
  }
  const samples = points.map((_, vertex) => {
    const { face, gap } = closest.get(vertex)!;
    return { vertex, face, distanceMm: lengthMm(gap) };
  });
  const regions = faces.map(({ ids, face }) => {
    const sampledMm = Math.max(...ids.map(i => samples[i]!.distanceMm));
    return { face, lowerMm: Math.max(0, sampledMm - errorMm), upperMm: ceilings[face]! + errorMm };
  });
  return {
    ...design, errorMm, samples, regions,
    lowerMm: Math.max(...regions.map(r => r.lowerMm)),
    upperMm: Math.max(...regions.map(r => r.upperMm)),
  };
}
