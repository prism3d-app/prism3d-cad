import { design, vector, type Point } from "../analysis/geometry.ts";
import {
  admitInspection, Exhausted, fixedView, inspectionLimits, invalidBudget, snapshotLimits, validDigest,
  type InspectionLimits,
} from "../analysis/packed.ts";
import type { PackedSurface } from "../analysis/query.ts";
import { fields, identifier } from "../evaluation/protocol.ts";
import { areaThreshold } from "../polygon/detail.ts";
import { checkedStroke, SculptError, type Brush, type Stroke } from "./stroke.ts";

export interface StrokeRequest {
  readonly ordinal: number;
  readonly faces: readonly number[];
  readonly stroke: Stroke;
}

export type FanEdit = { maxDeviationMm: number } & (
  | { kind: "subdivide" }
  | { kind: "adaptive"; splitAboveMm2: number }
  | { kind: "simplify"; centres: readonly number[] }
);

export type PackedEdit = StrokeRequest | {
  readonly ordinal: number;
  readonly faces: readonly number[];
  readonly detail: FanEdit;
};

export interface SculptJob {
  readonly version: "sculpt.v1";
  readonly space: "design";
  readonly units: "mm";
  readonly invocation: string;
  readonly body: string;
  readonly generation: number;
  readonly source: PackedSurface;
  readonly mask: {
    readonly format: "mask.f32le.v1";
    readonly sourceSha256: string;
    readonly sha256: string;
    readonly bytes: Uint8Array;
  };
  readonly mode: "preview" | "rebuild";
  readonly alternatives: readonly PackedEdit[];
}

const countsCeiling = {
  bytes: inspectionLimits.bytes + 4 * inspectionLimits.vertices,
  faces: inspectionLimits.faces, vertices: inspectionLimits.vertices,
  projectedPairs: 2 * inspectionLimits.projectedPairs, candidatePairs: 2 * inspectionLimits.candidatePairs,
  alternatives: 8, selectedFaces: 4096, nodes: 2_000_000, candidates: 1_000_000,
  reportBytes: inspectionLimits.reportBytes,
};
export const sculptLimits = Object.freeze({ ...countsCeiling, maxMoveMm: 1_000_000 });
export type PackedSculptLimits = { readonly [K in keyof typeof sculptLimits]: number };
type Resource = keyof PackedSculptLimits | keyof InspectionLimits;
type Work = Record<keyof typeof countsCeiling, number>;
export type SculptRefusal =
  | { ok: false; reason: SculptError["code"] | "invalid-job" | "source-mismatch" | "lineage" }
  | { ok: false; reason: "limit"; limit: Resource };

export class LineageError extends Error {}

export function refuse(error: unknown): SculptRefusal {
  if (error instanceof LineageError) return { ok: false, reason: "lineage" };
  if (error instanceof Exhausted) return { ok: false, reason: "limit", limit: error.limit };
  if (error instanceof SculptError) return { ok: false, reason: error.code };
  if (error instanceof RangeError) return { ok: false, reason: "surface" };
  if (error instanceof TypeError) return { ok: false, reason: "invalid-job" };
  throw error;
}

function binding(job: SculptJob, maxMoveMm: number) {
  const { version, space, units, invocation, body, generation, mode } = job;
  if (version !== "sculpt.v1" || space !== design.space || units !== design.units) throw new TypeError();
  if (![invocation, body].every(identifier) || !Number.isSafeInteger(generation) || generation < 0) throw new TypeError();
  if (!["preview", "rebuild"].includes(mode)) throw new TypeError();
  return { version, space, units, invocation, body, generation, mode, maxMoveMm, maskFormat: job.mask.format,
    sourceSha256: job.source.sha256, maskSha256: job.mask.sha256 };
}

function checkMask(mask: SculptJob["mask"], size: number) {
  if (!fields(mask, ["bytes", "format", "sha256", "sourceSha256"])) throw new SculptError("mask");
  if (mask?.format !== "mask.f32le.v1" || mask.bytes?.byteLength !== size || !fixedView(mask.bytes, size)) {
    throw new SculptError("mask");
  }
}

function inputs(job: SculptJob) {
  if (!fields(job, ["version", "space", "units", "invocation", "body", "generation", "mode", "source", "mask", "alternatives"])) {
    throw new TypeError();
  }
  const { source, mask } = job;
  if (!fields(source, ["bytes", "errorMm", "sha256"])) throw new TypeError();
  const admission = admitInspection(source.bytes, source.bytes.byteLength, inspectionLimits);
  if (!admission.ok || source.errorMm !== 0) throw new SculptError("surface");
  checkMask(mask, 4 * admission.vertices);
  if (mask.sourceSha256 !== source.sha256 || ![source.sha256, mask.sha256].every(validDigest)) {
    throw new TypeError();
  }
  return admission;
}

const copyPoint = ([x, y, z]: Point): Point => [x, y, z];

function copyBrush(brush: Brush): Brush {
  switch (brush.kind) {
    case "draw": return { kind: brush.kind, heightMm: brush.heightMm, direction: copyPoint(brush.direction) };
    case "grab": return { kind: brush.kind, deltaMm: copyPoint(brush.deltaMm) };
    case "flatten": return { kind: brush.kind, normal: copyPoint(brush.normal) };
    case "inflate":
    case "deflate": return { kind: brush.kind, distanceMm: brush.distanceMm };
    case "smooth": return { kind: brush.kind };
    case "stamp": return {
      kind: brush.kind, depthMm: brush.depthMm, minorRadiusMm: brush.minorRadiusMm,
      normal: copyPoint(brush.normal), tangent: copyPoint(brush.tangent),
    };
    default: throw new SculptError("stroke");
  }
}

// Keep the exact request for the host, not just the normalized directions
// used by the evaluator. Copy only a bounded, validated wire shape.
function snapshotStroke(stroke: Stroke) {
  const keys = ["centresMm", "radiusMm", "strength", "falloff", "symmetry", "detail", "brush"];
  if (!fields(stroke, keys)) throw new SculptError("stroke");
  checkedStroke(stroke);
  const brush = copyBrush(stroke.brush);
  if (!fields(stroke.brush, Object.keys(brush))) throw new SculptError("stroke");
  const detail = stroke.detail === null ? null : adaptive(stroke.detail, "stroke");
  return { ...stroke, detail, brush, centresMm: stroke.centresMm.map(copyPoint) };
}

function adaptive(detail: NonNullable<Stroke["detail"]>, reason: "stroke" | "selection") {
  if (!fields(detail, ["maxDeviationMm", "splitAboveMm2"])) throw new SculptError(reason);
  try {
    areaThreshold(detail.splitAboveMm2);
  } catch (error) {
    if (error instanceof RangeError) throw new SculptError(reason);
    throw error;
  }
  return { maxDeviationMm: detail.maxDeviationMm, splitAboveMm2: detail.splitAboveMm2 };
}

function fanEdit(detail: FanEdit, count: number): FanEdit {
  const { kind, maxDeviationMm } = detail;
  if (kind === "subdivide" && fields(detail, ["kind", "maxDeviationMm"])) return { kind, maxDeviationMm };
  if (kind === "adaptive") {
    const { kind: _, ...options } = detail;
    return { kind, ...adaptive(options, "selection") };
  }
  if (kind !== "simplify" || !fields(detail, ["kind", "maxDeviationMm", "centres"])) throw new TypeError();
  return { kind, maxDeviationMm, centres: centreIds(detail.centres, count) };
}

function centreIds(ids: readonly number[], count: number) {
  if (!Array.isArray(ids) || ids.length !== count) throw new LineageError();
  const centres = [...ids];
  if (!centres.every(Number.isSafeInteger)) throw new LineageError();
  return centres;
}

function selection(faces: readonly number[], work: Work, charge: Charge) {
  if (!Array.isArray(faces) || !faces.length) throw new SculptError("selection");
  charge("selectedFaces", faces.length);
  let previous = -1;
  for (const face of faces) {
    if (!Number.isInteger(face) || face <= previous || face >= work.faces) throw new SculptError("selection");
    previous = face;
  }
}

function checkShape(request: PackedEdit) {
  if (!fields(request, ["ordinal", "faces", "stroke" in request ? "stroke" : "detail"])) throw new TypeError();
}

function prepareRequest(request: PackedEdit, work: Work, charge: Charge, seen: Set<number>): PackedEdit {
  checkShape(request);
  const { ordinal, faces } = request;
  if (!Number.isSafeInteger(ordinal) || ordinal < 0 || seen.has(ordinal)) throw new TypeError();
  seen.add(ordinal);
  selection(faces, work, charge);
  // Per selected face: its ID, one affected ID, and at most three XYZ edits.
  charge("reportBytes", 1024 + 400 * faces.length);
  if ("detail" in request) return { ordinal, faces: [...faces], detail: fanEdit(request.detail, faces.length) };
  const stroke = snapshotStroke(request.stroke);
  charge("reportBytes", 96 * stroke.centresMm.length);
  return { ordinal, faces: [...faces], stroke };
}

export function requestedDetail(request: PackedEdit): FanEdit | null {
  if ("detail" in request) return request.detail;
  return request.stroke.detail && { kind: "adaptive", ...request.stroke.detail };
}

function reserveDetail(request: PackedEdit, work: Work, limits: PackedSculptLimits, charge: Charge, cold: boolean) {
  const detail = requestedDetail(request);
  if (!detail) return;
  if (!Number.isFinite(detail.maxDeviationMm) || detail.maxDeviationMm < 0) throw new SculptError("budget");
  const n = request.faces.length;
  // Reserve for every selected face before decoding, even if the threshold
  // will later exclude some. Alternatives share input, never growth.
  const growth = detail.kind === "simplify" ? 0 : n;
  if (work.faces + 2 * growth > limits.faces) throw new Exhausted("faces");
  if (work.vertices + growth > limits.vertices) throw new Exhausted("vertices");
  if (work.bytes + 40 * growth > limits.bytes) throw new Exhausted("bytes");
  charge("reportBytes", 1024 + 512 * n);
  if (cold) charge("reportBytes", 4 * work.vertices + 40 * growth);
}

export type Charge = (key: keyof Work, count?: number) => void;

function meter(limits: PackedSculptLimits, work: Work): Charge {
  return (key, count = 1) => {
    if (work[key] + count > limits[key]) throw new Exhausted(key);
    work[key] += count;
  };
}

function checkedLimits(requested: PackedSculptLimits) {
  const limits = snapshotLimits(requested, sculptLimits);
  const { maxMoveMm, ...counts } = limits;
  const invalid = invalidBudget(counts, countsCeiling);
  if (invalid) throw new Exhausted(invalid);
  if (!(maxMoveMm > 0 && maxMoveMm <= sculptLimits.maxMoveMm)) throw new Exhausted("maxMoveMm");
  return limits;
}

export function prepareJob(job: SculptJob, requested: PackedSculptLimits) {
  const limits = checkedLimits(requested);
  const admission = inputs(job);
  const identity = binding(job, limits.maxMoveMm);
  const work: Work = {
    bytes: 0, faces: 0, vertices: 0, alternatives: 0, selectedFaces: 0, nodes: 0, candidates: 0, reportBytes: 0,
    projectedPairs: 0, candidatePairs: 0,
  };
  const charge = meter(limits, work);
  charge("bytes", admission.bytes + job.mask.bytes.length);
  charge("faces", admission.faces);
  charge("vertices", admission.vertices);
  const requests = job.alternatives;
  if (!Array.isArray(requests) || !requests.length || (identity.mode === "rebuild" && requests.length !== 1)) {
    throw new TypeError();
  }
  charge("alternatives", requests.length);
  charge("reportBytes", 1024 + (identity.mode === "rebuild" ? admission.bytes : 0));
  const seen = new Set<number>();
  const alternatives = Array.from(requests, item => prepareRequest(item, work, charge, seen));
  for (const request of alternatives) reserveDetail(request, work, limits, charge, identity.mode === "rebuild");
  return { identity, admission, alternatives, charge, work, limits, maxMove: vector([limits.maxMoveMm, 0, 0])[0] };
}

export type Prepared = ReturnType<typeof prepareJob>;

/** Header and aggregate request checks only. Repeat inside the worker. */
export function admitPackedSculpt(job: SculptJob, limits: PackedSculptLimits) {
  try {
    return { ok: true as const, work: prepareJob(job, limits).work };
  } catch (error) {
    return refuse(error);
  }
}
