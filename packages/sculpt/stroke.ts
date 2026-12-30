import { vector, type Point } from "../analysis/geometry.ts";

export type Brush =
  | { kind: "draw"; direction: Point; heightMm: number }
  | { kind: "grab"; deltaMm: Point }
  | { kind: "inflate" | "deflate"; distanceMm: number }
  | { kind: "smooth" }
  | { kind: "flatten"; normal: Point }
  | { kind: "stamp"; depthMm: number; normal: Point; tangent: Point; minorRadiusMm: number };

export interface Stroke {
  brush: Brush;
  centresMm: readonly Point[];
  radiusMm: number;
  strength: number;
  falloff: "linear" | "smooth";
  symmetry: "none" | "mirror-x";
  detail: { splitAboveMm2: number; maxDeviationMm: number } | null;
}

export class SculptError extends RangeError {
  constructor(readonly code: "selection" | "mask" | "stroke" | "depth" | "surface" | "budget" | "empty") {
    super(`Sculpt refused: ${code}`);
  }
}

export function scale([x, y, z]: Point, s: number): Point {
  return [x * s, y * s, z * s];
}

export function add([x, y, z]: Point, [a, b, c]: Point): Point {
  return [x + a, y + b, z + c];
}

export function dot([x, y, z]: Point, [a, b, c]: Point) {
  return x * a + y * b + z * c;
}

export function unit(v: Point): Point {
  const length = Math.hypot(...v);
  if (!length) throw new SculptError("surface");
  return scale(v, 1 / length);
}

function direction(p: Point) {
  vector(p);
  if (!Math.hypot(...p)) throw new SculptError("stroke");
  return unit(p);
}

function positive(n: number) {
  if (!Number.isFinite(n) || n <= 0 || n > 1e6) throw new SculptError("stroke");
}

function stamp(brush: Extract<Brush, { kind: "stamp" }>, radius: number) {
  const normal = direction(brush.normal), tangent = direction(brush.tangent);
  positive(brush.minorRadiusMm);
  if (brush.minorRadiusMm > radius || Math.abs(dot(normal, tangent)) > 1e-10) {
    throw new SculptError("stroke");
  }
  if (!Number.isFinite(brush.depthMm) || !brush.depthMm || Math.abs(brush.depthMm) > brush.minorRadiusMm / 2) {
    throw new SculptError("depth");
  }
  return { ...brush, normal, tangent };
}

function checkedBrush(brush: Brush, radius: number): Brush {
  if (!brush) throw new SculptError("stroke");
  switch (brush.kind) {
    case "stamp": return stamp(brush, radius);
    case "draw":
      positive(brush.heightMm);
      return { ...brush, direction: direction(brush.direction) };
    case "flatten": return { ...brush, normal: direction(brush.normal) };
    case "inflate":
    case "deflate": positive(brush.distanceMm); return brush;
    case "smooth": return brush;
    case "grab": vector(brush.deltaMm); return brush;
    default: throw new SculptError("stroke");
  }
}

function checkDabs(centres: readonly Point[]) {
  if (!Array.isArray(centres) || !centres.length || centres.length > 64) throw new SculptError("stroke");
  for (const centre of centres) vector(centre);
}

export function checkedStroke(stroke: Stroke) {
  const { radiusMm, strength, centresMm, symmetry, falloff } = stroke;
  if (stroke.detail !== null && typeof stroke.detail !== "object") throw new SculptError("stroke");
  positive(radiusMm);
  positive(strength);
  if (strength > 1 || !["none", "mirror-x"].includes(symmetry) || !["linear", "smooth"].includes(falloff)) {
    throw new SculptError("stroke");
  }
  checkDabs(centresMm);
  return { ...stroke, brush: checkedBrush(stroke.brush, radiusMm) };
}

export function mirror([x, y, z]: Point): Point {
  return [-x, y, z];
}

function distance(offset: Point, stroke: Stroke) {
  const { brush, radiusMm } = stroke;
  if (brush.kind !== "stamp") return Math.hypot(...offset) / radiusMm;
  const along = dot(offset, brush.tangent);
  const rest = add(offset, scale(brush.tangent, -along));
  return Math.hypot(along / radiusMm, Math.hypot(...rest) / brush.minorRadiusMm);
}

// Sample the envelope on the source, not a sequential replay of pointer events.
export function closest(point: Point, stroke: Stroke) {
  let nearest = 1;
  let offset: Point = [0, 0, 0];
  for (const centre of stroke.centresMm) {
    const relative = add(point, scale(centre, -1));
    const d = distance(relative, stroke);
    if (d < nearest) {
      offset = relative;
      nearest = d;
    }
  }
  const w = 1 - nearest;
  return { offset, weight: stroke.falloff === "linear" ? w : w * w * (3 - 2 * w) };
}
