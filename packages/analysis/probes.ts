import { dot, sub, type Triangle, type Vector } from "./geometry.ts";
import { lengthMm, nearer } from "./distance.ts";

// Keep the centroid as a sum of three vertices. Solve for the signed ray
// parameter and test the intersection against all half-spaces before division.
function crossing(origin3: Vector, direction: Vector, face: Triangle) {
  const denominator = dot(direction, face.normal);
  if (!denominator) return;
  const times3 = ([x, y, z]: Vector): Vector => [3n * x, 3n * y, 3n * z];
  const numerator = dot(sub(times3(face.corners[0]!), origin3), face.normal);
  if (!numerator) return;
  for (const { inward, start } of face.edges) {
    const side = dot(inward, sub(origin3, times3(start))) * denominator + dot(inward, direction) * numerator;
    if (denominator > 0n ? side < 0n : side > 0n) return;
  }
  const squared = { n: numerator ** 2n * dot(direction, direction), d: 9n * denominator ** 2n };
  return { outward: numerator * denominator > 0n, squared, face: face.face, opposing: denominator < 0n };
}

type Hit = NonNullable<ReturnType<typeof crossing>>;

function distance(hit: Hit | undefined) {
  if (!hit?.opposing) return;
  return { face: hit.face, mm: lengthMm(hit.squared) };
}

export function centroidSum(face: Triangle) {
  return face.corners.reduce<Vector>(([x, y, z], p) => [x + p[0], y + p[1], z + p[2]], [0n, 0n, 0n]);
}

/** First intersections in the inward and outward face-normal directions. */
export function probe(face: Triangle, targets: Iterable<Triangle>) {
  const origin3 = centroidSum(face);
  const nearest: { inward?: Hit; outward?: Hit } = {};
  for (const target of targets) {
    if (target === face) continue;
    const hit = crossing(origin3, face.normal, target);
    if (!hit) continue;
    const side = hit.outward ? "outward" : "inward";
    const previous = nearest[side];
    if (!previous || nearer(hit.squared, previous.squared) ||
      (hit.face < previous.face && !nearer(previous.squared, hit.squared))) nearest[side] = hit;
  }
  return { thickness: distance(nearest.inward), gap: distance(nearest.outward) };
}
