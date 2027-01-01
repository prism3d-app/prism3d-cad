import { maxMeshBytes } from "../analysis/geometry.ts";
import {
  counts, Exhausted, inspectionLimits, invalidBudget, snapshotLimits, validDigest, type InspectionLimits,
} from "../analysis/packed.ts";
import { brepFormat } from "../evaluation/occt.ts";
import { identifier, parseRecipe, sha256 } from "../evaluation/protocol.ts";
import { validateManufacturing, type Conversion, type Part } from "../manufacturing/index.ts";
import type { Seam } from "./seam.ts";

export const denseLimits = Object.freeze({
  inputBytes: 1_048_576, outputBytes: 1_048_576, faces: 16_384,
  projectedPairs: inspectionLimits.projectedPairs, candidatePairs: inspectionLimits.candidatePairs,
});
export type DenseLimits = { readonly [K in keyof typeof denseLimits]: number };

/** Exact sources and a host-selected conversion in the declared pose. */
export interface DenseSources {
  readonly version: 1;
  readonly invocation: string;
  readonly figure: { readonly id: string; readonly revision: string; readonly sha256: string };
  readonly mount: Part & { readonly revision: string; readonly conversionId: string };
  readonly seam: Seam;
  readonly requiredProtection: readonly string[];
}

export type DenseInputs = { readonly figure: Blob; readonly solid: Blob; readonly conversion: Conversion };

function validBinding({ figure, mount }: DenseSources) {
  return figure && mount && figure.id !== mount.id && validDigest(figure.sha256)
    && [figure.id, figure.revision, mount.id, mount.revision, mount.conversionId].every(identifier);
}

function validCollar(seam: Seam) {
  const ring = seam?.ring;
  return Array.isArray(ring) && ring.length >= 3 && ring.length <= 128;
}

function validProtocol(plan: DenseSources) {
  return plan?.version === 1 && identifier(plan.invocation) && Array.isArray(plan.requiredProtection);
}

export function denseRequest<P extends DenseSources, K extends string>(
  inputs: DenseInputs, request: P, limits: Record<K, number>, ceilings: Record<K, number>,
  supported: (plan: P) => boolean,
) {
  if (!validProtocol(request)) return { ok: false, reason: "invalid-plan" } as const;
  if (request.requiredProtection.length) return { ok: false, reason: "protection" } as const;
  if (!validBinding(request) || !validCollar(request.seam) || !supported(request)) {
    return { ok: false, reason: "invalid-plan" } as const;
  }
  const budget = snapshotLimits(limits, ceilings);
  const key = invalidBudget(budget, ceilings);
  if (key) return { ok: false, reason: "limit", limit: key } as const;
  const { figure, solid, conversion } = inputs;
  // Blob contents cannot change after this snapshot. The conversion and
  // plan metadata can; retain both before any awaits.
  return { ok: true, plan: structuredClone(request), budget, inputs: {
    figure: Blob.prototype.slice.call(figure), solid: Blob.prototype.slice.call(solid),
    conversion: structuredClone(conversion),
  } } as const;
}

export async function guardedDense<T>(run: () => Promise<T>) {
  try {
    return await run();
  } catch (error) {
    if (error instanceof Exhausted) return { ok: false, reason: "limit", limit: error.limit as keyof InspectionLimits } as const;
    if (error instanceof RangeError) return { ok: false, reason: "geometry" } as const;
    return { ok: false, reason: "invalid-plan" } as const;
  }
}

function conversionRecipe(json: string) {
  const recipe = parseRecipe(json);
  if (typeof recipe === "string" || recipe.operation !== "solid.tessellate" || recipe.version !== 1
    || recipe.inputs.length !== 1 || recipe.outputs.length !== 1 || recipe.inputs[0]!.representation !== brepFormat) return;
  return recipe;
}

function sameMeasurement(conversion: Extract<Conversion, { ok: true }>, part: DenseSources["mount"], sourceSha256: string) {
  const { result, evidence } = conversion;
  return evidence.id === part.conversionId && evidence.id === result.provenance.id
    && evidence.bodyId === part.id && evidence.recipeSha256 === result.provenance.recipeSha256
    && evidence.sourceSha256 === sourceSha256 && evidence.outputSha256 === part.sha256
    && evidence.surfaceErrorMm === part.surfaceErrorMm;
}

async function checkedMount({ solid, conversion }: DenseInputs, { mount }: DenseSources) {
  const recipe = conversionRecipe(mount.recipeJson);
  if (!recipe || !conversion.ok) return;
  const input = recipe.inputs[0]!;
  if (input.id !== mount.id || input.bytes !== solid.size
    || !sameMeasurement(conversion, mount, input.sha256) || input.sha256 !== await sha256(await solid.arrayBuffer())) return;
  const checked = await validateManufacturing({
    mode: "joined", surfaceToleranceMm: recipe.toleranceMm, parts: [mount],
  }, [conversion.result]);
  return checked.ok ? checked.parts[0] : undefined;
}

async function reserveShapes(figure: Blob, mount: Blob, budget: DenseLimits, localFaces: number) {
  const header = async (blob: Blob) => counts(new Uint8Array(await blob.slice(0, 8).arrayBuffer()), blob.size);
  const [shape, base] = await Promise.all([header(figure), header(mount)]);
  if (!shape) return { ok: false, reason: "geometry" } as const;
  if (!base) return { ok: false, reason: "conversion" } as const;
  // Charge the dense source and worst-case restored shell as well as the
  // converted mount and both local outputs of the most expensive mode.
  const faces = 2 * shape.faces + 3 * localFaces;
  const outputBytes = figure.size + 16 + 12 * 8 * localFaces;
  if (faces > budget.faces || base.faces > localFaces) return { ok: false, reason: "limit", limit: "faces" } as const;
  if (outputBytes > budget.outputBytes) return { ok: false, reason: "limit", limit: "outputBytes" } as const;
  return { ok: true, faces, outputBytes } as const;
}

async function reserve(inputs: DenseInputs, budget: DenseLimits, localFaces: number) {
  const { figure, solid, conversion } = inputs;
  if (!conversion.ok || conversion.result.outputs.length !== 1) return { ok: false, reason: "conversion" } as const;
  const mount = conversion.result.outputs[0]!.data;
  const inputBytes = figure.size + solid.size + mount.size;
  if (inputBytes > budget.inputBytes || mount.size > maxMeshBytes) return { ok: false, reason: "limit", limit: "inputBytes" } as const;
  const shape = await reserveShapes(figure, mount, budget, localFaces);
  if (!shape.ok) return shape;
  return { ok: true, reservation: { ...budget, inputBytes, faces: shape.faces, outputBytes: shape.outputBytes } } as const;
}

export async function bindDense(inputs: DenseInputs, plan: DenseSources, budget: DenseLimits, localFaces: number) {
  const admitted = await reserve(inputs, budget, localFaces);
  if (!admitted.ok) return admitted;
  const mount = await checkedMount(inputs, plan);
  if (!mount) return { ok: false, reason: "conversion" } as const;
  const figureBytes = new Uint8Array(await inputs.figure.arrayBuffer());
  if (await sha256(figureBytes) !== plan.figure.sha256) return { ok: false, reason: "source-mismatch" } as const;
  return { ok: true, mount, figureBytes, reservation: admitted.reservation } as const;
}

export async function densePart<T extends { bytes: Uint8Array<ArrayBuffer> }>(id: string, part: T) {
  return { ...part, id, sha256: await sha256(part.bytes) };
}
