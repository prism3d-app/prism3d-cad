import type { Triangle } from "./geometry.ts";

function compare(a: bigint, b: bigint) {
  return a < b ? -1 : a > b ? 1 : 0;
}

// Count projected pairs without enumerating them. A box ending exactly
// at the next start is still active: a single point can be a defect.
function projection(faces: Triangle[], axis: number) {
  const ordered = [...faces].sort((a, b) => compare(a.box[axis]!.min, b.box[axis]!.min));
  const ends = faces.map(face => face.box[axis]!.max).sort(compare);
  let expired = 0, pairs = 0;
  for (const [i, face] of ordered.entries()) {
    while (ends[expired]! < face.box[axis]!.min) expired++;
    pairs += i - expired;
  }
  return { axis, ordered, pairs };
}

// Choose the least crowded projection, including for flat sheets and
// stacks that all have identical bounds on the other two axes.
function sweep(faces: Triangle[]) {
  let best = projection(faces, 0);
  for (let axis = 1; axis < 3 && best.pairs; axis++) {
    const candidate = projection(faces, axis);
    if (candidate.pairs < best.pairs) best = candidate;
  }
  return best;
}

function overlaps(a: Triangle, b: Triangle, axis: number) {
  const x = a.box[axis]!, y = b.box[axis]!;
  return x.min <= y.max && y.min <= x.max;
}

/** Visit each overlapping pair of closed boxes once, without storing the pairs. */
export function visitOverlaps(
  faces: Triangle[], visit: (a: Triangle, b: Triangle) => void, admit?: (pairs: number) => void,
) {
  const { axis, ordered, pairs } = sweep(faces);
  admit?.(pairs);
  const u = (axis + 1) % 3, v = (axis + 2) % 3;
  for (const [i, a] of ordered.entries()) {
    for (let j = i + 1; j < ordered.length; j++) {
      const b = ordered[j]!;
      if (b.box[axis]!.min > a.box[axis]!.max) break;
      if (overlaps(a, b, u) && overlaps(a, b, v)) visit(a, b);
    }
  }
}
