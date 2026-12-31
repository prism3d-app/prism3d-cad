import { decodeMesh, maxFaces, maxMeshBytes } from "../analysis/geometry.ts";
import {
  counts, Exhausted, inspectionLimits, invalidBudget, snapshotLimits, validDigest, type InspectionLimits,
} from "../analysis/packed.ts";
import { brepFormat } from "../evaluation/occt.ts";
import { identifier, parseRecipe, sha256 } from "../evaluation/protocol.ts";
import { validateManufacturing, type Conversion, type Part } from "../manufacturing/index.ts";
import { fitFoot } from "./round-fit.ts";
import { separateFoot, type Seam } from "./seam.ts";
import type { Attachment } from "./index.ts";

export const denseFitLimits = Object.freeze({
  inputBytes: 1_048_576, outputBytes: 1_048_576, faces: 16_384,
  projectedPairs: inspectionLimits.projectedPairs, candidatePairs: inspectionLimits.candidatePairs,
});
export type DenseFitLimits = { readonly [K in keyof typeof denseFitLimits]: number };

/** Exact sources and a host-selected conversion in the already assembled pose. */
export interface DenseFitPlan {
  readonly version: 1;
  readonly invocation: string;
  readonly figure: { readonly id: string; readonly revision: string; readonly sha256: string };
  readonly mount: Part & { readonly revision: string; readonly conversionId: string };
  readonly seam: Seam;
  readonly attachment: Attachment;
  readonly requiredProtection: readonly string[];
}

type FitInputs = { readonly figure: Blob; readonly solid: Blob; readonly conversion: Conversion };

type Refusal =
  | { ok: false; reason: "invalid-plan" | "protection" | "source-mismatch" | "conversion" | "geometry" }
  | { ok: false; reason: "limit"; limit: keyof (DenseFitLimits & InspectionLimits) };

function validBinding({ figure, mount }: DenseFitPlan) {
  return figure && mount && figure.id !== mount.id && validDigest(figure.sha256)
    && [figure.id, figure.revision, mount.id, mount.revision, mount.conversionId].every(identifier);
}

function validLocalFit(seam: Seam, attachment: Attachment) {
  if (!Array.isArray(seam?.ring) || seam.ring.length < 3 || seam.ring.length > 128 || !attachment) return false;
  return (attachment.kind === "pin" || attachment.kind === "magnets")
    && Number.isSafeInteger(attachment.maxFaces) && attachment.maxFaces >= 1 && attachment.maxFaces <= maxFaces;
}

function admitPlan(request: DenseFitPlan): DenseFitPlan | Refusal {
  if (request?.version !== 1 || !identifier(request.invocation) || !Array.isArray(request.requiredProtection)) {
    return { ok: false, reason: "invalid-plan" };
  }
  if (request.requiredProtection.length) return { ok: false, reason: "protection" };
  if (!validBinding(request) || !validLocalFit(request.seam, request.attachment)) {
    return { ok: false, reason: "invalid-plan" };
  }
  return structuredClone(request);
}

function conversionRecipe(json: string) {
  const recipe = parseRecipe(json);
  if (typeof recipe === "string" || recipe.operation !== "solid.tessellate" || recipe.version !== 1
    || recipe.inputs.length !== 1 || recipe.outputs.length !== 1) return;
  return recipe;
}

function sameMeasurement(conversion: Extract<Conversion, { ok: true }>, part: DenseFitPlan["mount"], sourceSha256: string) {
  const { result, evidence } = conversion;
  return evidence.id === part.conversionId && evidence.id === result.provenance.id
    && evidence.bodyId === part.id && evidence.recipeSha256 === result.provenance.recipeSha256
    && evidence.sourceSha256 === sourceSha256 && evidence.outputSha256 === part.sha256
    && evidence.surfaceErrorMm === part.surfaceErrorMm;
}

async function checkedMount({ solid, conversion }: FitInputs, { mount }: DenseFitPlan) {
  const recipe = conversionRecipe(mount.recipeJson);
  if (!recipe || !conversion.ok) return;
  const input = recipe.inputs[0]!;
  if (input.representation !== brepFormat || input.id !== mount.id || input.bytes !== solid.size
    || !sameMeasurement(conversion, mount, input.sha256) || input.sha256 !== await sha256(await solid.arrayBuffer())) return;
  const checked = await validateManufacturing({
    mode: "joined", surfaceToleranceMm: recipe.toleranceMm, parts: [mount],
  }, [conversion.result]);
  return checked.ok ? checked.parts[0] : undefined;
}

async function reserveShapes(figure: Blob, mount: Blob, budget: DenseFitLimits, localFaces: number) {
  const header = async (blob: Blob) => counts(new Uint8Array(await blob.slice(0, 8).arrayBuffer()), blob.size);
  const [shape, base] = await Promise.all([header(figure), header(mount)]);
  if (!shape) return { ok: false, reason: "geometry" } as const;
  if (!base) return { ok: false, reason: "conversion" } as const;
  // Charge the dense source and worst-case restored shell as well as the
  // converted mount and both local outputs. Each local face contributes
  // at most three new vertices.
  const faces = 2 * shape.faces + 3 * localFaces;
  const outputBytes = figure.size + 16 + 12 * 8 * localFaces;
  if (faces > budget.faces || base.faces > localFaces) return { ok: false, reason: "limit", limit: "faces" } as const;
  if (outputBytes > budget.outputBytes) return { ok: false, reason: "limit", limit: "outputBytes" } as const;
  return { ok: true, faces, outputBytes } as const;
}

async function reserve(inputs: FitInputs, budget: DenseFitLimits, localFaces: number) {
  const { figure, solid, conversion } = inputs;
  if (!conversion.ok || conversion.result.outputs.length !== 1) return { ok: false, reason: "conversion" } as const;
  const mount = conversion.result.outputs[0]!.data;
  const inputBytes = figure.size + solid.size + mount.size;
  if (inputBytes > budget.inputBytes || mount.size > maxMeshBytes) return { ok: false, reason: "limit", limit: "inputBytes" } as const;
  const shape = await reserveShapes(figure, mount, budget, localFaces);
  if (!shape.ok) return shape;
  return { ok: true, reservation: { ...budget, inputBytes, faces: shape.faces, outputBytes: shape.outputBytes } } as const;
}

async function part<T extends { bytes: Uint8Array<ArrayBuffer> }>(id: string, part: T) {
  return { ...part, id, sha256: await sha256(part.bytes) };
}

async function fit(inputs: FitInputs, plan: DenseFitPlan, budget: DenseFitLimits) {
  const admitted = await reserve(inputs, budget, plan.attachment.maxFaces);
  if (!admitted.ok) return admitted;
  const mount = await checkedMount(inputs, plan);
  if (!mount) return { ok: false, reason: "conversion" } as const;
  const bytes = new Uint8Array(await inputs.figure.arrayBuffer());
  if (await sha256(bytes) !== plan.figure.sha256) return { ok: false, reason: "source-mismatch" } as const;
  const source = separateFoot(bytes, plan.seam, { ...inspectionLimits,
    projectedPairs: budget.projectedPairs, candidatePairs: budget.candidatePairs });
  const pair = fitFoot(decodeMesh(new Uint8Array(await mount.data.arrayBuffer()), 0), source.foot,
    plan.seam, plan.attachment, mount.surfaceErrorMm);
  const figure = source.restore(pair.foot.bytes);
  const parts = [
    await part(plan.mount.id, pair.mount),
    await part(plan.figure.id, { ...pair.foot, bytes: figure.bytes, volumeMm3: figure.volumeMm3 }),
  ] as const;
  return { ok: true, plan, parts, reservation: admitted.reservation, clearanceLowerMm: pair.clearanceLowerMm,
    work: { source: source.work, restored: figure.work } } as const;
}

/** Worker-side proof only. The host still owns currency, approval and adoption. */
export async function fitDense(inputs: FitInputs, request: DenseFitPlan, limits: DenseFitLimits) {
  try {
    const plan = admitPlan(request);
    if ("ok" in plan) return plan;
    const budget = snapshotLimits(limits, denseFitLimits);
    const key = invalidBudget(budget, denseFitLimits);
    if (key) return { ok: false, reason: "limit", limit: key } as const;
    const { figure, solid, conversion } = inputs;
    // Blob contents cannot change after this snapshot. The conversion
    // object can; retain its expected metadata before any awaits.
    const bound = { figure: Blob.prototype.slice.call(figure), solid: Blob.prototype.slice.call(solid),
      conversion: structuredClone(conversion) };
    return await fit(bound, plan, budget);
  } catch (error) {
    if (error instanceof Exhausted) return { ok: false, reason: "limit", limit: error.limit } as const;
    if (error instanceof RangeError) return { ok: false, reason: "geometry" } as const;
    return { ok: false, reason: "invalid-plan" } as const;
  }
}
