export {
  hollowMiniature, miniatureLimits, type MiniatureLimits, type MiniatureRecipe, type MiniatureResult,
} from "./miniature.ts";
import { clearance } from "../analysis/distance.ts";
import type { Mesh } from "../analysis/geometry.ts";
import { constructKey, constructRound, type makeFeature } from "./feature.ts";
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
  const { a, b } = constructRound(first, second, options);
  const gap = options.kind === "pin" ? fit(a, b) : Math.min(a.radiusLowerMm, b.radiusLowerMm) - options.diameterMm / 2;
  return pair(options.axis.name, a, b, gap, options.clearanceMm);
}

/** Split at the transverse seat plane and add one rectangular male/female key. */
export function splitKeyed(mesh: Mesh, options: Key) {
  const { a, b } = constructKey(mesh, options);
  return pair(options.axis.name, a, b, fit(a, b), options.clearanceMm);
}

export { splitForEnvelope, type SplitPlan, type SplitSource, type SplitResult } from "./split.ts";
export { fitDense, denseFitLimits, type DenseFitPlan, type DenseFitLimits } from "./dense-fit.ts";
export { joinDense, denseJoinLimits, type DenseJoinPlan, type DenseJoinLimits } from "./dense-join.ts";
export type { DenseLocalOptions, DenseLocalBlob, DenseLocalRecord } from "./dense-local.ts";
