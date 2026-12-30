import { Kind, minimumMm, radians, segment, signedGap, type Row, type Segment } from "./line";
import { identifier } from "./protocol";

// Arc angles are fixed relative to sketch axes. Radius is an unknown.
export type Round =
  | readonly [id: string, center: string, radius: number]
  | readonly [id: string, center: string, radius: number, start: number, sweep: number];
type Datum = readonly [id: string, kind: "point", x: number, y: number];
type Axis = readonly [id: string, kind: "line", x: number, y: number, endX: number, endY: number];
type Rim =
  | readonly [id: string, kind: "circle", x: number, y: number, radius: number]
  | readonly [id: string, kind: "arc", x: number, y: number, radius: number, start: number, sweep: number];
export type Guide = Datum | Axis | Rim;
export type Guided =
  | readonly [id: string, kind: "arcStart" | "arcEnd", point: string, arc: string]
  | readonly [id: string, kind: "radius" | "diameter", round: string, parameter: string]
  | readonly [id: string, kind: "touching" | "midpoint", point: string, guide: string]
  | readonly [id: string, kind: "symmetric", point: string, guide: string, axis: string]
  | readonly [id: string, kind: "concentric" | "equalRadius" | "external", round: string, rim: string]
  | readonly [id: string, kind: "tangent", moving: string, fixed: string, side: "left" | "right"];

export const inRange = (x: unknown): x is number => typeof x === "number" && Math.abs(x) <= 10000;

function arc(start: unknown, sweep: unknown) {
  return inRange(start) && inRange(sweep) && Math.abs(sweep) > 0 && Math.abs(sweep) < 360;
}

export function validRound(value: unknown): value is Round {
  if (!Array.isArray(value) || !identifier(value[0]) || !identifier(value[1])) return false;
  if (!inRange(value[2]) || value[2] <= minimumMm) return false;
  return value.length === 3 || (value.length === 5 && arc(value[3], value[4]));
}

export function validGuide(value: unknown): value is Guide {
  if (!Array.isArray(value) || !identifier(value[0]) || !value.slice(2).every(inRange)) return false;
  switch (value[1]) {
    case "point": return value.length === 4;
    case "line": return value.length === 6 && !!segment(value, 2, 4);
    case "circle": return value.length === 5 && value[4] > minimumMm;
    case "arc": return value.length === 7 && value[4] > minimumMm && arc(value[5], value[6]);
    default: return false;
  }
}

export interface Geometry {
  slots: Map<string, number>;
  lines: Map<string, Segment>;
  xy: number[];
  rounds: Map<string, { center: number; radius: number; shape: Round }>;
  guides: Map<string, Guide>;
}

function target(index: number, x: number, y: number): Row {
  return [Kind.Target, index, 0, x, y, 0];
}

function pointRule(rule: Guided, geometry: Geometry, fixed: Guide): Row | undefined {
  const index = geometry.slots.get(rule[2]);
  if (index === undefined) return;
  const [, type, x, y] = fixed;
  if (rule[1] === "midpoint" && type === "line") return target(index, (x + fixed[4]) / 2, (y + fixed[5]) / 2);
  if (type !== "point") return;
  if (rule[1] === "touching") return target(index, x, y);
  if (rule[1] !== "symmetric") return;
  const axis = geometry.guides.get(rule[4]);
  if (axis?.[1] !== "line") return;
  const u = segment([axis[2], axis[3], axis[4], axis[5]], 0, 2)!;
  const distance = u.x * (y - axis[3]) - u.y * (x - axis[2]);
  return target(index, x + 2 * u.y * distance, y - 2 * u.x * distance);
}

function circleRule(rule: Guided, geometry: Geometry, fixed: Rim): Row | undefined {
  const round = geometry.rounds.get(rule[2]);
  if (!round) return;
  const { center, radius } = round;
  const [, , x, y, r] = fixed;
  switch (rule[1]) {
    case "concentric": return target(center, x, y);
    case "equalRadius": return [Kind.Radius, center, radius, 0, 0, r];
    case "external":
      if (Math.hypot(geometry.xy[center]! - x, geometry.xy[center + 1]! - y) <= minimumMm) return;
      return [Kind.External, center, radius, x, y, r];
    default: return;
  }
}

function roundOnLine(geometry: Geometry, moving: string, axis: Axis, sign: number): Row | undefined {
  const round = geometry.rounds.get(moving);
  if (!round) return;
  const [, , x, y, u, v] = axis;
  const { center, radius } = round;
  const coords = [x, y, u, v, geometry.xy[center]!, geometry.xy[center + 1]!];
  if (Math.abs(signedGap(coords, 0, 2, 4)) <= minimumMm) return;
  return [Kind.RoundOnLine, center, radius, x, y, sign, u, v];
}

function tangent(geometry: Geometry, moving: string, fixed: Guide, side: string): Row | undefined {
  if (side !== "left" && side !== "right") return;
  const sign = side === "left" ? 1 : -1;
  const [, kind, x, y] = fixed;
  if (kind === "line") return roundOnLine(geometry, moving, fixed, sign);
  const line = geometry.lines.get(moving);
  if (!line || kind === "point") return;
  if (Math.abs(signedGap([...geometry.xy, x, y], ...line, geometry.xy.length)) <= minimumMm) return;
  return [Kind.LineOnRound, ...line, x, y, fixed[4], sign];
}

function endpoint(geometry: Geometry, point: string, arc: string, end: boolean): Row | undefined {
  const index = geometry.slots.get(point);
  const round = geometry.rounds.get(arc);
  if (index === undefined || !round || round.shape.length !== 5) return;
  if (!segment(geometry.xy, round.center, index)) return;
  const angle = round.shape[3] + (end ? round.shape[4] : 0);
  return [Kind.ArcEndpoint, round.center, round.radius, index, 0, angle * radians];
}

function dimension(geometry: Geometry, moving: string, radius: number): Row | undefined {
  const round = geometry.rounds.get(moving);
  if (!round || radius <= minimumMm) return;
  return [Kind.Radius, round.center, round.radius, 0, 0, radius];
}

export function guideRow(rule: Guided, geometry: Geometry, value: number): Row | undefined {
  const [, kind, moving, id] = rule;
  if (kind === "arcStart" || kind === "arcEnd") return endpoint(geometry, moving, id, kind === "arcEnd");
  if (kind === "radius") return dimension(geometry, moving, value);
  if (kind === "diameter") return dimension(geometry, moving, value / 2);
  const fixed = geometry.guides.get(id);
  if (!fixed) return;
  if (kind === "tangent") return tangent(geometry, moving, fixed, rule[4]);
  if (fixed[1] === "point" || fixed[1] === "line") return pointRule(rule, geometry, fixed);
  return circleRule(rule, geometry, fixed);
}
