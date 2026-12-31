export {
  hollowMiniature, miniatureLimits, type MiniatureLimits, type MiniatureRecipe, type MiniatureResult,
} from "./miniature.ts";
import { clearance } from "../analysis/distance.ts";
import { roundingMm, type Mesh, type Point } from "../analysis/geometry.ts";
import { circle, makeFeature, positive, socketRadius } from "./feature.ts";
import type { Axis } from "./seat.ts";

export type { Axis } from "./seat.ts";
export { hollow, type Shell } from "./shell.ts";

interface Limits {
  readonly axis: Axis;
  readonly depthMm: number;
  readonly clearanceMm: number;
  readonly minWallMm: number;
  readonly maxFaces: number;
}

export interface Attachment extends Limits {
  readonly kind: "magnets" | "pin";
  readonly diameterMm: number;
  readonly sides: number;
}

export interface Key extends Limits {
  readonly widthMm: number;
  readonly heightMm: number;
}

function opposite({ name, origin, direction: [x, y, z] }: Axis): Axis {
  return { name, origin, direction: [-x, -y, -z] };
}

type Feature = ReturnType<typeof makeFeature>;

function pair(name: string, a: Feature, b: Feature, lowerMm: number, minimum: number) {
  if (lowerMm < minimum) throw new RangeError("Insufficient fit allowance");
  const part = ({ body, wallLowerMm }: Feature) => ({ mesh: body, wallLowerMm });
  return { axis: name, first: part(a), second: part(b), clearanceLowerMm: lowerMm };
}

function fit(a: Feature, b: Feature) {
  const gap = clearance(a.skin, b.skin);
  return gap.distanceMm - gap.errorMm;
}

/** Direction points from the first body into the second. The original
 * design poses are retained, including when cutting both sides of a seat. */
export function attach(first: Mesh, second: Mesh, options: Attachment) {
  const { axis, kind, sides, diameterMm, depthMm, clearanceMm, minWallMm, maxFaces } = options;
  positive(diameterMm, depthMm, clearanceMm, minWallMm);
  if (kind !== "magnets" && kind !== "pin") throw new RangeError("Unknown attachment");
  const radius = diameterMm / 2;
  const socket = circle(socketRadius(radius, clearanceMm, sides), sides);
  const pin = kind === "pin";
  const a = makeFeature(first, axis, false, pin ? circle(radius, sides) : socket,
    pin ? depthMm : -depthMm, minWallMm, maxFaces);
  const reserve = pin ? clearanceMm + 4 * roundingMm : 0;
  const b = makeFeature(second, opposite(axis), false, socket, -depthMm - reserve, minWallMm, maxFaces);
  const gap = pin ? fit(a, b) : Math.min(a.radiusLowerMm, b.radiusLowerMm) - radius;
  return pair(axis.name, a, b, gap, clearanceMm);
}

function rectangle(width: number, height: number, gap: number): Point[] {
  const x = width / 2 + gap, y = height / 2 + gap;
  return [[-x, -y, 0], [x, -y, 0], [x, y, 0], [-x, y, 0]];
}

/** Split at the transverse seat plane and add one rectangular male/female key. */
export function splitKeyed(mesh: Mesh, options: Key) {
  const { axis, widthMm, heightMm, depthMm, clearanceMm, minWallMm, maxFaces } = options;
  positive(widthMm, heightMm, depthMm, clearanceMm, minWallMm);
  const reserve = clearanceMm + 4 * roundingMm;
  const key = rectangle(widthMm, heightMm, 0), socket = rectangle(widthMm, heightMm, reserve);
  const a = makeFeature(mesh, axis, true, key, depthMm, minWallMm, maxFaces);
  const b = makeFeature(mesh, opposite(axis), true, socket, -depthMm - reserve, minWallMm, maxFaces);
  return pair(axis.name, a, b, fit(a, b), clearanceMm);
}
