import { contactLine } from "./contact";
import { Kind, minimumMm, type Row } from "./line";
import { errorMm, type Problem, type SolvedSketch } from "./sketch";

type Path =
  | { kind: "locked" }
  | { kind: "linear"; x: number; y: number }
  | { kind: "circular"; x: number; y: number };
type Offset = readonly [number, number];

function restriction(xy: Float64Array, row: Row): Path | undefined {
  const [kind, a, b, x, y] = row;
  if (kind === Kind.Scalar && b === -1) return { kind: "linear", x: a % 2, y: 1 - a % 2 };
  if (kind === Kind.Target) return { kind: "locked" };
  if (kind === Kind.External) return { kind: "circular", x: x - xy[a]!, y: y - xy[a + 1]! };
  if (kind !== Kind.RoundOnLine && kind !== Kind.LineOnRound) return;
  const axis = contactLine(xy, row);
  return { kind: "linear", x: axis.x, y: axis.y };
}

// In displacement space all paths pass through the solved origin. Distinct
// circles or intersecting lines have no continuous shared rigid translation.
function samePath(first: Path, second: Path) {
  if (first.kind === "linear" && second.kind === "linear") {
    return Math.abs(first.x * second.y - first.y * second.x) <= 1e-12;
  }
  if (first.kind === "circular" && second.kind === "circular") {
    return Math.hypot(first.x - second.x, first.y - second.y) <= errorMm;
  }
  return false;
}

function project(path: Path | undefined, dx: number, dy: number): Offset | undefined {
  if (!path) return [dx, dy];
  if (path.kind === "locked") return [0, 0];
  const { x, y } = path;
  if (path.kind === "linear") {
    const distance = x * dx + y * dy;
    return [distance * x, distance * y];
  }
  const length = Math.hypot(dx - x, dy - y);
  if (length <= minimumMm) return; // every point on the circle is equally close
  const radius = Math.hypot(x, y);
  const correction = (radius - length) / length;
  return [dx + (dx - x) * correction, dy + (dy - y) * correction];
}

function freedom(path: Path | undefined, dof: number): SolvedSketch["freedom"] {
  if (!path) return { across: true, up: true, internal: dof - 2 };
  if (path.kind === "locked") return { across: false, up: false, internal: dof };
  if (path.kind === "linear" && (path.x === 0 || path.y === 0)) {
    return { across: path.y === 0, up: path.x === 0, internal: dof - 1 };
  }
  return { across: false, up: false, internal: dof - 1, path: path.kind };
}

function trajectory(problem: Problem, xy: Float64Array) {
  let path: Path | undefined;
  const rules: { id: string; path: Path }[] = [];
  for (const [i, row] of problem.rows.entries()) {
    const next = restriction(xy, row);
    if (!next || (path && samePath(path, next))) continue;
    rules.push({ id: problem.sketch.constraints[i]![0], path: next });
    path = path ? { kind: "locked" } : next;
    if (path.kind === "locked") break;
  }
  return { path, rules };
}

function misses(path: Path | undefined, dx: number, dy: number, offset: Offset | undefined) {
  if (!offset) return true;
  const radius = path?.kind === "circular" ? Math.hypot(path.x, path.y) : 0;
  return Math.hypot(dx - offset[0], dy - offset[1]) > Number.EPSILON * 16 * Math.max(radius, Math.hypot(dx, dy));
}

function moveAlong(move: NonNullable<Problem["sketch"]["translation"]>, { path, rules }: ReturnType<typeof trajectory>) {
  const [id, mode, dx, dy] = move;
  const displacement = project(path, dx, dy);
  if (!displacement) return;
  if (misses(path, dx, dy, displacement) && (mode === "exact" || Math.hypot(...displacement) <= 1e-12)) {
    const ids = rules.filter(rule => misses(rule.path, dx, dy, project(rule.path, dx, dy))).map(rule => rule.id);
    if (!ids.length) return;
    return { conflict: [id, ...ids] };
  }
  // Projection tests feasibility. Apply an admitted exact request verbatim,
  // then check the actual translated geometry against every constraint.
  return { displacement: mode === "exact" ? [dx, dy] as const : displacement };
}

export function position(problem: Problem, xy: Float64Array, dof: number) {
  const route = trajectory(problem, xy);
  const available = freedom(route.path, dof);
  if (available.internal < 0) return;
  const move = problem.sketch.translation;
  if (!move) return { freedom: available, displacement: [0, 0] as const };
  const result = moveAlong(move, route);
  return result && { freedom: available, ...result };
}
