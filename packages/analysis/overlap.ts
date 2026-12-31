import type { Triangle } from "./geometry.ts";

function compare(a: bigint, b: bigint) {
  return a < b ? -1 : a > b ? 1 : 0;
}

// Sort exact endpoints once. For each interval, [start, stop) runs
// from its own start rank through the last start tied with or below
// its maximum. Use input slots, not face IDs (a sculpt may pass a subset).
function projection(faces: Triangle[], axis: number) {
  const bounds = faces.map(face => face.box[axis]!);
  const order = faces.map((_, i) => i).sort((a, b) => compare(bounds[a]!.min, bounds[b]!.min));
  const ends = [...order].sort((a, b) => compare(bounds[a]!.max, bounds[b]!.max));
  const start = new Uint32Array(faces.length), stop = new Uint32Array(faces.length);
  for (let i = 0; i < order.length; i++) start[order[i]!] = i;
  let next = 0, pairs = 0;
  for (const id of ends) {
    while (next < order.length && bounds[order[next]!]!.min <= bounds[id]!.max) next++;
    stop[id] = next;
    // Charge only later starts. Each unordered pair belongs to one interval.
    pairs += next - start[id]! - 1;
  }
  return { order, start, stop, pairs };
}

type Projection = ReturnType<typeof projection>;

function overlaps({ start, stop }: Projection, a: number, b: number) {
  return start[a]! < stop[b]! && start[b]! < stop[a]!;
}

/** Visit each overlapping pair of closed boxes once, without storing the pairs. */
export function visitOverlaps(
  faces: Triangle[], visit: (a: Triangle, b: Triangle) => void, admit?: (pairs: number) => void,
) {
  const axes: Projection[] = [];
  for (let axis = 0; axis < 3; axis++) {
    const projected = projection(faces, axis);
    if (!projected.pairs) {
      admit?.(0);
      return;
    }
    axes.push(projected);
  }
  // Stable sort retains the original axis tie-break and face visit order.
  axes.sort((a, b) => a.pairs - b.pairs);
  const { order, stop, pairs } = axes[0]!;
  const u = axes[1]!, v = axes[2]!;
  admit?.(pairs);
  for (let i = 0; i < order.length; i++) {
    const a = order[i]!;
    for (let j = i + 1; j < stop[a]!; j++) {
      const b = order[j]!;
      if (overlaps(u, a, b) && overlaps(v, a, b)) visit(faces[a]!, faces[b]!);
    }
  }
}
