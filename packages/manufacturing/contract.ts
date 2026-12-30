import type { Point } from "../analysis/index.ts";
import type { Evaluated, Invocation } from "../evaluation/protocol.ts";

export interface Opening {
  readonly name: string;
  readonly mouth: Point;
  readonly inward: Point;
  readonly depthMm: number;
  readonly diameterMm: number;
  readonly toleranceMm: number;
}

/** Independent host evidence for one exact, already placed manufacturing output. */
export interface Part {
  readonly id: string;
  readonly recipeJson: string;
  readonly sha256: string;
  readonly surfaceErrorMm: number;
  readonly pose: readonly [Point, Point, Point];
}

type Mate = Part & { readonly opening: Opening };
export type ManufacturingPlan = { readonly surfaceToleranceMm: number } & (
  | { readonly mode: "joined"; readonly parts: readonly [Part & { readonly opening?: never }] }
  | { readonly mode: "detachable"; readonly parts: readonly [Mate, Mate] }
);

export interface OpeningCheck extends Opening {
  readonly measuredDiameterMm: number;
  readonly errorMm: number;
  readonly limitingFace: number;
}

export interface CheckedPart extends Evaluated {
  readonly provenance: Invocation;
  readonly pose: Part["pose"];
  readonly surfaceErrorMm: number;
  readonly components: 1;
  readonly volumeMm3: number;
  readonly volumeErrorMm3: number;
  readonly opening: OpeningCheck | null;
}

export interface Refused {
  ok: false;
  reason: "invalid-plan" | "invalid-result" | "stale" | "outputs" | "surface" | "bytes"
    | "topology" | "pose" | "opening" | "limit";
  partId?: string;
}

export type ManufacturingResult = Refused | {
  ok: true;
  mode: ManufacturingPlan["mode"];
  surfaceToleranceMm: number;
  parts: readonly CheckedPart[];
};
