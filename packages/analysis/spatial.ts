import { boxDistanceSquared, type Triangle, type Vector } from "./geometry.ts";
import { preferred, type Squared } from "./distance.ts";
import { centroidSum } from "./probes.ts";

type Bounds = Pick<Triangle, "box">;
type Tree = Bounds & ({ children: [Tree, Tree] } | { leaf: Triangle[] });
export type Charge = (key: "nodes" | "candidates") => void;

function extent(faces: Triangle[], slots: number[], axis: number) {
  let { min, max } = faces[slots[0]!]!.box[axis]!;
  for (const slot of slots) {
    const interval = faces[slot]!.box[axis]!;
    if (interval.min < min) min = interval.min;
    if (interval.max > max) max = interval.max;
  }
  return { min, max };
}

// Rank exact doubled centres once per axis. Equal centres must get the
// same rank so each stable child sort preserves the order from its parent.
function centreRanks(faces: Triangle[], axis: number) {
  const centres = faces.map(face => {
    const { min, max } = face.box[axis]!;
    return min + max;
  });
  const order = faces.map((_, i) => i).sort((a, b) => {
    const x = centres[a]!, y = centres[b]!;
    return x < y ? -1 : x > y ? 1 : 0;
  });
  const ranks = new Uint32Array(faces.length);
  let rank = 0, previous: bigint | undefined;
  for (let i = 0; i < order.length; i++) {
    const slot = order[i]!;
    const centre = centres[slot]!;
    if (centre !== previous) rank = i;
    ranks[slot] = rank;
    previous = centre;
  }
  return ranks;
}

export function index(faces: Triangle[]): Tree {
  const axes = [0, 1, 2];
  const ranks = faces.length > 4 ? axes.map(axis => centreRanks(faces, axis)) : [];
  function build(slots: number[]): Tree {
    const box = axes.map(axis => extent(faces, slots, axis));
    if (slots.length <= 4) return { box, leaf: slots.map(i => faces[i]!) };
    const spans = box.map(({ min, max }) => max - min);
    const axis = spans.reduce((best, value, i) => value > spans[best]! ? i : best, 0);
    const rank = ranks[axis]!;
    slots.sort((a, b) => rank[a]! - rank[b]!);
    const middle = Math.floor(slots.length / 2);
    return { box, children: [build(slots.slice(0, middle)), build(slots.slice(middle))] };
  }
  return build(faces.map((_, i) => i));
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

function scan(leaf: Triangle[], lower: Lower, score: Score, charge: Charge, best?: Match) {
  for (const face of leaf) {
    charge("candidates");
    if (best && lower(face) * best.gap.d > best.gap.n) continue;
    const gap = score(face);
    if (!best || preferred(gap, face.face, best.gap, best.face)) best = { gap, face: face.face };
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

function restrict(low: Fraction | undefined, high: Fraction | undefined, a: bigint, b: bigint, d: bigint) {
  const { start, end } = slab(a, b, d);
  return {
    low: !low || greater(start, low) ? start : low,
    high: !high || greater(high, end) ? end : high,
  };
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
    ({ low, high } = restrict(low, high, a, b, d));
    if (greater(low, high)) return false;
  }
  return true;
}

function* targets(tree: Tree, includes: (node: Bounds) => boolean, charge: Charge) {
  const pending = [tree];
  while (pending.length) {
    charge("nodes");
    const node = pending.pop()!;
    if (!includes(node)) continue;
    if ("children" in node) pending.push(...node.children);
    else for (const target of node.leaf) {
      charge("candidates");
      yield target;
    }
  }
}

export function lineTargets(tree: Tree, face: Triangle, charge: Charge) {
  const origin3 = centroidSum(face);
  return targets(tree, node => crosses(node, origin3, face.normal), charge);
}

export function boxTargets(tree: Tree, face: Triangle, charge: Charge) {
  return targets(tree, node => boxDistanceSquared(face, node) === 0n, charge);
}
