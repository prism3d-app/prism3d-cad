// Private ABI of engines/planegcs/solver.cpp. Offsets name the X slot of
// a point, except for scalar rows, which address individual coordinates.
export enum Kind {
  Scalar, Length, Direction, Parallel, Perpendicular, Equal, Angle, Gap,
  Target, Radius, RoundOnLine, External, LineOnRound, ArcEndpoint,
}
export type Row = readonly [kind: Kind, a: number, b: number, c: number, d: number, value: number, s?: number, t?: number];
export type Segment = readonly [start: number, end: number];
export type Line = readonly [id: string, from: string, to: string];
export type Relation =
  | readonly [id: string, kind: "length" | "direction", line: string, parameter: string]
  | readonly [id: string, kind: "parallel" | "perpendicular" | "equal", first: string, second: string]
  | readonly [id: string, kind: "angle" | "gap", first: string, second: string, parameter: string];

export const minimumMm = 1e-6;
export const radians = Math.PI / 180;
type Coordinates = ArrayLike<number>;

export function segment(xy: Coordinates, a: number, b: number) {
  const dx = xy[b]! - xy[a]!, dy = xy[b + 1]! - xy[a + 1]!;
  const length = Math.hypot(dx, dy);
  if (length <= minimumMm) return;
  return { x: dx / length, y: dy / length, length };
}

export function indexLines(lines: readonly Line[], slots: Map<string, number>, xy: Coordinates) {
  const index = new Map<string, Segment>();
  const edges = new Set<string>();
  for (const [id, from, to] of lines) {
    const a = slots.get(from), b = slots.get(to);
    if (a === undefined || b === undefined || !segment(xy, a, b)) return;
    const key = `${Math.min(a, b)}:${Math.max(a, b)}`;
    if (edges.has(key)) return;
    edges.add(key);
    index.set(id, [a, b]);
  }
  return index;
}

// At a shared vertex use outgoing rays; otherwise preserve authored traversal.
function angle(xy: Coordinates, first: Segment, second: Segment, degrees: number): Row | undefined {
  if (!(degrees > 0 && degrees < 180)) return;
  let [a, b] = first, [c, d] = second;
  if (second.includes(b)) [a, b] = [b, a];
  if (first.includes(d)) [c, d] = [d, c];
  const u = segment(xy, a, b)!, v = segment(xy, c, d)!;
  const cross = u.x * v.y - u.y * v.x;
  if (Math.abs(cross) <= 1e-9) return; // no unambiguous turn side
  return [Kind.Angle, a, b, c, d, Math.sign(cross) * degrees * radians];
}

export function signedGap(xy: Coordinates, a: number, b: number, c: number) {
  const u = segment(xy, a, b)!;
  return u.x * (xy[c + 1]! - xy[a + 1]!) - u.y * (xy[c]! - xy[a]!);
}

type PairKind = Exclude<Relation[1], "length" | "direction">;
function pair(kind: PairKind, first: Segment, second: Segment, xy: Coordinates, value: number): Row | undefined {
  const [a, b] = first, [c, d] = second;
  switch (kind) {
    case "parallel": return [Kind.Parallel, a, b, c, d, 0];
    case "perpendicular": return [Kind.Perpendicular, a, b, c, d, 0];
    case "equal": return [Kind.Equal, a, b, c, d, segment(xy, a, b)!.length];
    case "angle": return angle(xy, first, second, value);
    case "gap": {
      const start = signedGap(xy, a, b, c), end = signedGap(xy, a, b, d);
      if (value <= minimumMm || Math.min(Math.abs(start), Math.abs(end)) <= minimumMm || start * end < 0) return;
      return [Kind.Gap, a, b, c, d, value];
    }
  }
}

export function lineRow(rule: Relation, lines: Map<string, Segment>, xy: Coordinates, value: number): Row | undefined {
  const [, kind, id, other] = rule;
  const first = lines.get(id);
  if (!first) return;
  if (kind === "length") return value > minimumMm ? [Kind.Length, ...first, 0, 0, value] : undefined;
  if (kind === "direction") return [Kind.Direction, ...first, 0, 0, value * radians];
  const second = lines.get(other);
  if (!second || id === other) return;
  return pair(kind, first, second, xy, value);
}
