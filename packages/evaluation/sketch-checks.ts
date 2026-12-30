import { Kind, minimumMm, segment, signedGap, type Row } from "./line";
import { guideError, guideGradients } from "./contact";
import { errorMm, type Problem } from "./sketch";

// Compare angular errors as transverse distances, with a one mm lever
// minimum so a tiny segment cannot pass with an arbitrary orientation.
function angularError(actual: number, expected: number, length: number) {
  const delta = actual - expected;
  return Math.abs(Math.atan2(Math.sin(delta), Math.cos(delta))) * Math.max(1, length);
}

function pairError(row: Row, xy: Float64Array, seed: number[]) {
  const [kind, a, b, c, d, value] = row;
  const u = segment(xy, a, b)!, v = segment(xy, c, d)!;
  if (kind === Kind.Equal) return Math.abs(u.length - v.length);
  const cross = u.x * v.y - u.y * v.x, dot = u.x * v.x + u.y * v.y;
  const scale = Math.max(1, u.length, v.length);
  if (kind === Kind.Angle) return angularError(Math.atan2(cross, dot), value, scale);
  if (kind === Kind.Perpendicular) return Math.abs(dot) * scale;
  const parallel = Math.abs(cross) * scale;
  if (kind === Kind.Parallel) return parallel;
  const target = Math.sign(signedGap(seed, a, b, c)) * value;
  return Math.max(parallel, Math.abs(signedGap(xy, a, b, c) - target), Math.abs(signedGap(xy, a, b, d) - target));
}

function residual(row: Row, xy: Float64Array, seed: number[]) {
  const [kind, a, b, , , value] = row;
  if (kind === Kind.Scalar) return Math.abs(xy[a]! - (xy[b] ?? 0) - value);
  const u = segment(xy, a, b)!;
  if (kind === Kind.Length) return Math.abs(u.length - value);
  if (kind === Kind.Direction) return angularError(Math.atan2(u.y, u.x), value, u.length);
  return pairError(row, xy, seed);
}

// Check rank at the *solved* coordinates, not just the seed where PlaneGCS
// diagnoses the system. These are differential constraints on point motion.
function difference(size: number, a: number, b: number, x: number, y = 0) {
  const row = Array<number>(size).fill(0);
  row[a] = x;
  if (b >= 0) row[b] = -x;
  if (y) {
    row[a + 1] = y;
    row[b + 1] = -y;
  }
  return row;
}

function subtract(a: number[], b: number[], scale = 1) {
  return a.map((n, i) => n - b[i]! * scale);
}

function gapGradient(xy: Float64Array, a: number, b: number, c: number) {
  const u = segment(xy, a, b)!;
  const projection = (xy[c]! - xy[a]!) * u.x + (xy[c + 1]! - xy[a + 1]!) * u.y;
  const turn = difference(xy.length, b, a, -u.y / u.length, u.x / u.length);
  return subtract(difference(xy.length, c, a, -u.y, u.x), turn, projection);
}

function gradients(xy: Float64Array, [kind, a, b, c, d]: Row) {
  const size = xy.length;
  if (kind === Kind.Scalar) return [difference(size, a, b, 1)];
  const u = segment(xy, a, b)!;
  const along = difference(size, b, a, u.x, u.y);
  const turn = difference(size, b, a, -u.y / u.length, u.x / u.length);
  if (kind === Kind.Length) return [along];
  if (kind === Kind.Direction) return [turn];
  const v = segment(xy, c, d)!;
  if (kind === Kind.Equal) return [subtract(along, difference(size, d, c, v.x, v.y))];
  // Parallel, perpendicular and included angles all fix relative rotation.
  const relative = subtract(turn, difference(size, d, c, -v.y / v.length, v.x / v.length));
  if (kind !== Kind.Gap) return [relative];
  // Either line defines the same separation once parallel. Use the longer
  // baseline so a tiny segment's rotation cannot swamp independent translation.
  const gap = u.length >= v.length ? gapGradient(xy, a, b, c) : gapGradient(xy, c, d, a);
  return [relative, gap];
}

function degrees(xy: Float64Array, rows: Row[]) {
  const basis: number[][] = [];
  const equations = rows.flatMap(rule => rule[0] >= Kind.Target ? guideGradients(xy, rule) : gradients(xy, rule));
  for (let row of equations) {
    const original = Math.hypot(...row);
    for (const axis of basis) {
      const projection = row.reduce((sum, n, i) => sum + n * axis[i]!, 0);
      row = subtract(row, axis, projection);
    }
    const length = Math.hypot(...row);
    if (length > original * 1e-9) basis.push(row.map(n => n / length));
  }
  return xy.length - basis.length;
}

export function measure(problem: Problem, xy: Float64Array, dof: number) {
  for (const [a, b] of problem.lines.values()) if (!segment(xy, a, b)) return;
  for (const { radius } of problem.rounds.values()) if (xy[radius]! <= minimumMm) return;
  const error = Math.max(...problem.rows.map((rule, i) =>
    rule[0] >= Kind.Target ? guideError(problem, xy, i) : residual(rule, xy, problem.xy)));
  if (!(error <= errorMm) || dof !== degrees(xy, problem.rows)) return;
  return error;
}
