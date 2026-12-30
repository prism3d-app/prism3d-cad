import { Kind, minimumMm, radians, segment, type Row } from "./line";
import type { Problem } from "./sketch";

// Distance along the circumference to the nearest admitted endpoint.
// The directed interval may wrap through zero or run clockwise.
function arcError(dx: number, dy: number, radius: number, start?: number, sweep?: number) {
  if (start === undefined || sweep === undefined) return 0;
  const tau = 2 * Math.PI;
  const delta = (Math.atan2(dy, dx) - start * radians) * Math.sign(sweep);
  const progress = ((delta % tau) + tau) % tau;
  return radius * Math.max(0, Math.min(progress - Math.abs(sweep) * radians, tau - progress));
}

// Unit tangent and signed normal distance from the line to the centre.
export function contactLine(xy: Float64Array, [kind, a, b, c, d, , s, t]: Row) {
  const moving = kind === Kind.LineOnRound;
  const axis = moving ? segment(xy, a, b)! : segment([c, d, s!, t!], 0, 2)!;
  const dx = moving ? c - xy[a]! : xy[a]! - c;
  const dy = moving ? d - xy[a + 1]! : xy[a + 1]! - d;
  const { x, y } = axis;
  return { ...axis, distance: x * dy - y * dx, projection: x * dx + y * dy };
}

function lineError(problem: Problem, xy: Float64Array, index: number) {
  const row = problem.rows[index]!;
  const [kind, , b, , , value, side] = row;
  const { x, y, distance, length, projection } = contactLine(xy, row);
  const [, , moving, fixed] = problem.sketch.constraints[index]!;
  const outside = Math.max(0, -projection, projection - length);
  if (kind === Kind.LineOnRound) {
    const guide = problem.guides.get(fixed)!;
    const sweep = guide[1] === "arc" ? arcError(y * side!, -x * side!, value, guide[5], guide[6]) : 0;
    return Math.max(outside, sweep, Math.abs(distance - value * side!));
  }
  const { shape } = problem.rounds.get(moving)!;
  const sweep = arcError(y * value, -x * value, xy[b]!, shape[3], shape[4]);
  return Math.max(outside, sweep, Math.abs(distance - xy[b]! * value));
}

function externalError(problem: Problem, xy: Float64Array, index: number) {
  const [, a, b, x, y, radius] = problem.rows[index]!;
  const [, , moving, fixed] = problem.sketch.constraints[index]!;
  const { shape } = problem.rounds.get(moving)!;
  const guide = problem.guides.get(fixed)!;
  const dx = x - xy[a]!, dy = y - xy[a + 1]!;
  const distance = Math.hypot(dx, dy);
  if (distance <= minimumMm) return Infinity;
  return Math.max(
    Math.abs(distance - (xy[b]! + radius)),
    arcError(dx, dy, xy[b]!, shape[3], shape[4]),
    guide[1] === "arc" ? arcError(-dx, -dy, radius, guide[5], guide[6]) : 0,
  );
}

export function guideError(problem: Problem, xy: Float64Array, index: number) {
  const [kind, a, b, x, y, value] = problem.rows[index]!;
  if (kind === Kind.ArcEndpoint) {
    const dx = xy[x]! - xy[a]! - xy[b]! * Math.cos(value);
    const dy = xy[x + 1]! - xy[a + 1]! - xy[b]! * Math.sin(value);
    return Math.hypot(dx, dy);
  }
  if (kind === Kind.Target) return Math.hypot(xy[a]! - x, xy[a + 1]! - y);
  if (kind === Kind.Radius) {
    const scale = problem.sketch.constraints[index]![1] === "diameter" ? 2 : 1;
    return scale * Math.abs(xy[b]! - value);
  }
  if (kind === Kind.External) return externalError(problem, xy, index);
  return lineError(problem, xy, index);
}

function unit(size: number, index: number) {
  const gradient = Array<number>(size).fill(0);
  gradient[index] = 1;
  return gradient;
}

export function guideGradients(xy: Float64Array, row: Row) {
  const [kind, a, b, x, y, value] = row;
  const size = xy.length;
  if (kind === Kind.Target) return [unit(size, a), unit(size, a + 1)];
  if (kind === Kind.Radius) return [unit(size, b)];
  if (kind === Kind.ArcEndpoint) {
    const dx = unit(size, x), dy = unit(size, x + 1);
    dx[a] = dy[a + 1] = -1;
    dx[b] = -Math.cos(value);
    dy[b] = -Math.sin(value);
    return [dx, dy];
  }
  const gradient = Array<number>(size).fill(0);
  if (kind === Kind.External) {
    const distance = Math.hypot(xy[a]! - x, xy[a + 1]! - y);
    gradient[a] = (xy[a]! - x) / distance;
    gradient[a + 1] = (xy[a + 1]! - y) / distance;
    gradient[b] = -1;
  } else {
    const axis = contactLine(xy, row);
    if (kind === Kind.RoundOnLine) {
      gradient[a] = -axis.y;
      gradient[a + 1] = axis.x;
      gradient[b] = -value;
    } else {
      // Normal motion of the projected contact interpolates the endpoints.
      const t = axis.projection / axis.length;
      gradient[a] = -axis.y * (1 - t);
      gradient[a + 1] = axis.x * (1 - t);
      gradient[b] = -axis.y * t;
      gradient[b + 1] = axis.x * t;
    }
  }
  return [gradient];
}
