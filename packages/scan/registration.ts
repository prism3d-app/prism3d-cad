import { triangles, type Mesh, type Point } from "../analysis/geometry.ts";

export interface Observation {
  readonly id: string;
  readonly data: Mesh | readonly Point[];
  /** Origin, positive Z endpoint and positive X calibration mark, in source units. */
  readonly anchors: readonly [Point, Point, Point];
  readonly units: "mm" | "cm" | "in";
  /** Null requests calibration from confirmed dimensions, never unit inference. */
  readonly scale: number | null;
}

export interface HandlePlan {
  readonly lengthMm: number;
  readonly calibrationMm: number;
  readonly rings: number;
  readonly sectors: number;
  readonly toleranceMm: number;
  readonly minimumRadiusMm: number;
  /** Only these missing interior cells may be interpolated. */
  readonly fill: readonly number[];
  readonly capEnds: true;
  readonly maxSamples: number;
  readonly maxFaces: number;
}

export interface Sample {
  observation: string;
  index: number;
  point: Point;
  radius: number;
  cell: number;
  offsetMm: number;
}

export function finite(n: number) {
  return Number.isFinite(n) && n > 0 && n <= 1e6;
}

function checked(point: Point) {
  if (!Array.isArray(point) || point.length !== 3 || !Array.from(point).every(Number.isFinite)) {
    throw new RangeError("Expected a finite scan point");
  }
  return point;
}

function delta(p: Point, q: Point, scale: number): Point {
  return [(p[0] - q[0]) * scale, (p[1] - q[1]) * scale, (p[2] - q[2]) * scale];
}

export function dot(a: Point, b: Point) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function unit(v: Point): Point {
  const length = Math.hypot(...v);
  if (!finite(length)) throw new RangeError("Degenerate scan frame");
  return [v[0] / length, v[1] / length, v[2] / length];
}

export function cross(a: Point, b: Point): Point {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function frame({ anchors, units, scale }: Observation, plan: HandlePlan) {
  if (anchors.length !== 3) throw new RangeError("Expected three anchors");
  const [origin, end, mark] = [checked(anchors[0]), checked(anchors[1]), checked(anchors[2])];
  const nominal = { mm: 1, cm: 10, in: 25.4 }[units];
  // Solve one scalar from the axial measurement. The independent radial
  // mark must then agree; do not average two conflicting calibrations.
  const correction = scale === null ? plan.lengthMm / Math.hypot(...delta(end, origin, nominal)) : scale;
  const mmPerUnit = nominal * correction;
  if (!finite(correction) || !finite(mmPerUnit)) throw new RangeError("Invalid scale");
  const axis = delta(end, origin, mmPerUnit);
  const radial = delta(mark, origin, mmPerUnit);
  const z = unit(axis), y = unit(cross(z, radial)), x = unit(cross(y, z));
  const axialError = Math.abs(Math.hypot(...axis) - plan.lengthMm);
  const markError = Math.hypot(dot(radial, x) - plan.calibrationMm, dot(radial, z));
  const place = (p: Point): Point => {
    const v = delta(checked(p), origin, mmPerUnit);
    return checked([dot(x, v), dot(y, v), dot(z, v)]);
  };
  const transform = [x, y, z].flatMap(row => [
    ...row.map(n => n * mmPerUnit), -dot(row, origin) * mmPerUnit,
  ]);
  return { place, transform, residualMm: Math.max(axialError, markError),
    scale: correction, scaleSource: scale === null ? "calibrated" as const : "provided" as const };
}

export function position(plan: HandlePlan, cell: number, radius: number): Point {
  const angle = (cell % plan.sectors) * 2 * Math.PI / plan.sectors;
  return [radius * Math.cos(angle), radius * Math.sin(angle),
    Math.floor(cell / plan.sectors) * plan.lengthMm / (plan.rings - 1)];
}

function sample(plan: HandlePlan, point: Point, index: number, observation: string): Sample {
  const { rings, sectors, lengthMm } = plan;
  const [x, y, z] = point;
  const ring = Math.max(0, Math.min(rings - 1, Math.round(z / lengthMm * (rings - 1))));
  const sector = Math.round(Math.atan2(y, x) * sectors / (2 * Math.PI));
  const cell = ring * sectors + (sector + sectors) % sectors;
  const radius = Math.hypot(x, y);
  const offsetMm = Math.hypot(...delta(point, position(plan, cell, radius), 1));
  if (!Number.isFinite(offsetMm)) throw new RangeError("Invalid sample");
  return { observation, index, point, radius, cell, offsetMm };
}

export function register(observation: Observation, plan: HandlePlan) {
  const { data, id } = observation;
  const { place, ...calibration } = frame(observation, plan);
  if ("points" in data) {
    if (observation.units !== "mm") throw new RangeError("Mesh already in mm");
    triangles(data);
  }
  const raw = "points" in data ? data.points : data;
  const samples = Array.from(raw, (p, i) => sample(plan, place(p), i, id));
  return { id, samples, units: observation.units, ...calibration };
}
