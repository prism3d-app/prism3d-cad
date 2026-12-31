import { boxDistanceSquared, type Triangle, type Vector } from "./geometry.ts";
import { nearer, type Squared } from "./distance.ts";
import { centroidSum } from "./probes.ts";

type Bounds = Pick<Triangle, "box">;
type Tree = Bounds & ({ children: [Tree, Tree] } | { leaf: Triangle[] });
export type Charge = (key: "nodes" | "candidates") => void;

function extent(faces: Triangle[], axis: number) {
  let { min, max } = faces[0]!.box[axis]!;
  for (const face of faces) {
    const interval = face.box[axis]!;
    if (interval.min < min) min = interval.min;
    if (interval.max > max) max = interval.max;
  }
  return { min, max };
}

// Median by centre on the longest axis. Equal-centre and identical boxes
// still split in half. Sorting only private lists preserves all source IDs.
function build(faces: Triangle[]): Tree {
  const box = [0, 1, 2].map(axis => extent(faces, axis));
  if (faces.length <= 4) return { box, leaf: faces };
  const spans = box.map(({ min, max }) => max - min);
  const axis = spans.reduce((best, value, i) => value > spans[best]! ? i : best, 0);
  const centre = (face: Triangle) => face.box[axis]!.min + face.box[axis]!.max;
  faces.sort((a, b) => Number(centre(a) - centre(b)));
  const middle = Math.floor(faces.length / 2);
  return { box, children: [build(faces.slice(0, middle)), build(faces.slice(middle))] };
}

export function index(faces: Triangle[]) {
  return build([...faces]);
}

export function pointBox(p: Vector): Bounds {
  return { box: p.map(x => ({ min: x, max: x })) };
}

export interface Match {
  face: number;
  gap: Squared;
}

type Lower = (target: Bounds) => bigint;
type Score = (face: Triangle) => Squared;

function better(best: Match | undefined, gap: Squared, face: number) {
  return !best || nearer(gap, best.gap) || (face < best.face && !nearer(best.gap, gap));
}

function scan(leaf: Triangle[], lower: Lower, score: Score, charge: Charge, best?: Match) {
  for (const face of leaf) {
    charge("candidates");
    if (best && lower(face) * best.gap.d > best.gap.n) continue;
    const gap = score(face);
    if (better(best, gap, face.face)) best = { gap, face: face.face };
  }
  return best;
}

/** A lower bound equal to the current minimum can still win on source ID. */
export function closest(tree: Tree, lower: Lower, score: Score, charge: Charge): Match {
  let best: Match | undefined;
  function bound(node: Tree) {
    charge("nodes");
    return lower(node);
  }
  function visit(node: Tree, minimum: bigint) {
    if (best && minimum * best.gap.d > best.gap.n) return;
    if ("leaf" in node) {
      best = scan(node.leaf, lower, score, charge, best);
      return;
    }
    const [a, b] = node.children;
    const x = bound(a), y = bound(b);
    if (x <= y) { visit(a, x); visit(b, y); }
    else { visit(b, y); visit(a, x); }
  }
  visit(tree, bound(tree));
  return best!;
}

// For a common target triangle, the largest corner-to-box distance
// lower-bounds the largest corner-to-triangle distance.
export function cornerBound(corners: Vector[]) {
  const points = corners.map(pointBox);
  return (target: Bounds) => {
    let maximum = 0n;
    for (const point of points) {
      const distance = boxDistanceSquared(point, target);
      if (distance > maximum) maximum = distance;
    }
    return maximum;
  };
}

interface Fraction { n: bigint; d: bigint }

function slab(a: bigint, b: bigint, d: bigint) {
  if (d > 0n) return { start: { n: a, d }, end: { n: b, d } };
  return { start: { n: -b, d: -d }, end: { n: -a, d: -d } };
}

function greater(a: Fraction, b: Fraction) {
  return a.n * b.d > b.n * a.d;
}

// Test the complete line through the centroid (both ray directions).
// Numerators use three times the coordinates, denominators stay positive.
function crosses(node: Bounds, origin3: Vector, direction: Vector) {
  let low: Fraction | undefined, high: Fraction | undefined;
  for (let i = 0; i < 3; i++) {
    const { min, max } = node.box[i]!;
    const a = min * 3n - origin3[i]!, b = max * 3n - origin3[i]!, d = direction[i]!;
    if (d === 0n) {
      if (a > 0n || b < 0n) return false;
      continue;
    }
    const { start, end } = slab(a, b, d);
    if (!low || greater(start, low)) low = start;
    if (!high || greater(high, end)) high = end;
    if (greater(low, high)) return false;
  }
  return true;
}

export function* lineTargets(tree: Tree, face: Triangle, charge: Charge) {
  const origin3 = centroidSum(face);
  const pending = [tree];
  while (pending.length) {
    charge("nodes");
    const node = pending.pop()!;
    if (!crosses(node, origin3, face.normal)) continue;
    if ("children" in node) pending.push(...node.children);
    else for (const target of node.leaf) {
      charge("candidates");
      yield target;
    }
  }
}
