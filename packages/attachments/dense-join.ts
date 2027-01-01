import { decodeMesh, design, encodeMesh, maxFaces, maxMeshBytes, vector, type Point } from "../analysis/geometry.ts";
import { inspectionLimits } from "../analysis/packed.ts";
import { booleanLimits, meshFormat } from "../evaluation/boolean.ts";
import type { Evaluated, Pins, Recipe, Result, Source } from "../evaluation/index.ts";
import { identifier, positive, sha256, validPins } from "../evaluation/protocol.ts";
import type { Part } from "../manufacturing/contract.ts";
import { matchesPose } from "../manufacturing/plan.ts";
import { certifyOverlap } from "./dense-overlap.ts";
import { bindDense, denseLimits, densePart, denseRequest, guardedDense, type DenseInputs, type DenseSources } from "./dense-source.ts";
import { denseLocalKey, localMismatch, localReservation, readLocal, retainLocal, snapshotLocal, type DenseLocalOptions } from "./dense-local.ts";
import { separateFoot } from "./seam.ts";

export const denseJoinLimits = Object.freeze({ ...denseLimits, ...booleanLimits });
export type DenseJoinLimits = { readonly [K in keyof typeof denseJoinLimits]: number };

export interface DenseJoinPlan extends DenseSources {
  readonly union: { readonly pins: Pins; readonly toleranceMm: number };
  readonly overlap: { readonly centre: Point; readonly radiusMm: number };
  readonly output: {
    readonly id: string;
    readonly pose: Part["pose"];
    readonly volumeMm3: number;
    readonly volumeToleranceMm3: number;
  };
}

type Operands = readonly [Blob, Blob];
type Evaluate = (recipeJson: string, sources: Operands, signal: AbortSignal) => Promise<Result>;

function validJoin({ union, overlap, output, figure, mount }: DenseJoinPlan) {
  if (!union || !overlap || !output) return false;
  vector(overlap.centre);
  return validPins(union.pins) && identifier(output.id) && ![figure.id, mount.id].includes(output.id)
    && [union.toleranceMm, overlap.radiusMm, output.volumeMm3, output.volumeToleranceMm3].every(positive)
    && output.volumeToleranceMm3 < output.volumeMm3;
}

function cancelled() {
  return { ok: false, reason: "cancelled" } as const;
}

function limit(field: keyof DenseJoinLimits) {
  return { ok: false, reason: "limit", limit: field } as const;
}

function descriptor(id: string, data: Blob, digest: string): Source {
  return { ...design, id, bytes: data.size, representation: meshFormat, references: [], sha256: digest };
}

async function unionRecipe(plan: DenseJoinPlan, sources: Operands): Promise<Recipe> {
  const [mount, foot] = sources;
  const footDigest = await sha256(await foot.arrayBuffer());
  return {
    protocol: 1, version: 1, operation: "mesh.union", pins: plan.union.pins, toleranceMm: plan.union.toleranceMm,
    parameters: {}, inputs: [descriptor(plan.mount.id, mount, plan.mount.sha256), descriptor(plan.figure.id, foot, footDigest)],
    outputs: [{ id: plan.output.id, representation: meshFormat }],
  };
}

const invalid = { ok: false, reason: "invalid-result" } as const;
type Receipt = Extract<Result, { ok: true }>;

async function matchesUnion(provenance: Receipt["provenance"], recipe: Recipe) {
  const json = JSON.stringify(recipe);
  return identifier(provenance.id) && !("reusedFrom" in provenance) && JSON.stringify(provenance.recipe) === json
    && provenance.recipeSha256 === await sha256(new TextEncoder().encode(json));
}

function meshPort(port: Evaluated | undefined, id: string): port is Evaluated {
  return port?.id === id && port.representation === meshFormat
    && port.space === "design" && port.units === "mm" && !("transform" in port) && port.data instanceof Blob;
}

async function unionOutput(result: Receipt, recipe: Recipe, budget: DenseJoinLimits) {
  const { provenance, outputs } = structuredClone(result);
  const port = outputs[0];
  if (outputs.length !== 1 || !meshPort(port, recipe.outputs[0]!.id)) return invalid;
  if (port.data.size > Math.min(budget.resultBytes, maxMeshBytes)) return limit("resultBytes");
  if (!await matchesUnion(provenance, recipe)) return invalid;
  const bytes = new Uint8Array(await port.data.arrayBuffer());
  if (port.bytes !== bytes.length || await sha256(bytes) !== port.sha256) return invalid;
  return { ok: true, bytes, union: { id: provenance.id, recipeSha256: provenance.recipeSha256,
    outputSha256: port.sha256, bytes: bytes.length } } as const;
}

async function execute(recipe: Recipe, sources: Operands, budget: DenseJoinLimits, evaluate: Evaluate, signal: AbortSignal) {
  if (signal.aborted) return cancelled();
  let result: Result;
  try {
    result = await evaluate(JSON.stringify(recipe), sources, signal);
  } catch {
    return signal.aborted ? cancelled() : invalid;
  }
  if (signal.aborted) return cancelled();
  if (!result.ok) return { ok: false, reason: "union", unionReason: result.reason } as const;
  return unionOutput(result, recipe, budget);
}

async function prepare(inputs: DenseInputs, plan: DenseJoinPlan, budget: DenseJoinLimits) {
  if (budget.workingBytes < booleanLimits.workingBytes) return limit("workingBytes");
  const bound = await bindDense(inputs, plan, budget, maxFaces);
  if (!bound.ok) return bound;
  const { figureBytes, mount, reservation } = bound;
  const source = separateFoot(figureBytes, plan.seam, { ...inspectionLimits,
    projectedPairs: budget.projectedPairs, candidatePairs: budget.candidatePairs });
  const foot = new Blob([encodeMesh(source.foot.points, source.foot.indices)]);
  const operands = [mount.data, foot] as const;
  if (operands.some(operand => operand.size > budget.operandBytes)) return limit("operandBytes");
  const mesh = decodeMesh(new Uint8Array(await mount.data.arrayBuffer()), 0);
  if (!certifyOverlap(mesh, source.foot, plan.seam, plan.overlap.centre, plan.overlap.radiusMm,
    mount.surfaceErrorMm, plan.union.toleranceMm)) return { ok: false, reason: "overlap" } as const;
  return { ok: true, source, reservation, operands } as const;
}

function validJoined({ mesh, volumeMm3 }: ReturnType<ReturnType<typeof separateFoot>["restore"]>, plan: DenseJoinPlan) {
  return Math.abs(volumeMm3 - plan.output.volumeMm3) <= plan.output.volumeToleranceMm3 && matchesPose(mesh, plan.output.pose);
}

async function retainedUnion(
  prior: NonNullable<DenseLocalOptions["prior"]>, key: string, recipe: Recipe, budget: DenseJoinLimits,
) {
  const [port] = prior.approved.ports;
  const union = prior.approved.union;
  const recipeSha256 = await sha256(new TextEncoder().encode(JSON.stringify(recipe)));
  if (!union || !port || !identifier(union.id) || union.recipeSha256 !== recipeSha256
    || union.outputSha256 !== port.sha256 || union.bytes !== port.bytes) return localMismatch;
  const parts = await readLocal(prior, key, [recipe.outputs[0]!.id], Math.min(budget.resultBytes, maxMeshBytes));
  return parts ? { ok: true, bytes: parts[0]!.bytes, union } as const : localMismatch;
}

async function joinLocal(
  plan: DenseJoinPlan, operands: Operands, budget: DenseJoinLimits, evaluate: Evaluate,
  signal: AbortSignal, options: DenseLocalOptions | undefined,
) {
  const recipe = await unionRecipe(plan, operands);
  const controls = [recipe.outputs[0]!.id, JSON.stringify(recipe.pins), recipe.toleranceMm,
    plan.overlap.centre, plan.overlap.radiusMm, plan.output.volumeToleranceMm3];
  const key = options && await denseLocalKey(plan, options, [recipe.inputs[0]!.sha256, recipe.inputs[1]!.sha256], "join", controls);
  const local = key && options?.prior
    ? await retainedUnion(options.prior, key, recipe, budget) : await execute(recipe, operands, budget, evaluate, signal);
  return { local, key };
}

async function retainedJoin(
  plan: DenseJoinPlan, key: string | undefined, options: DenseLocalOptions | undefined,
  bytes: Uint8Array<ArrayBuffer>, union: Extract<Awaited<ReturnType<typeof unionOutput>>, { ok: true }>["union"],
) {
  if (!key) return {};
  return { retained: await retainLocal(plan, key, [{ id: plan.output.id, bytes }], options?.prior?.approved, union) };
}

async function join(
  inputs: DenseInputs, plan: DenseJoinPlan, budget: DenseJoinLimits, evaluate: Evaluate, signal: AbortSignal,
  retention: Extract<ReturnType<typeof snapshotLocal<DenseJoinLimits>>, { ok: true }>,
) {
  if (signal.aborted) return cancelled();
  const prepared = await prepare(inputs, plan, budget);
  if (!prepared.ok) return prepared;
  const { operands, reservation, source } = prepared;
  const { options, retainedBytes, retentionBytes } = retention;
  const { local, key } = await joinLocal(plan, operands, budget, evaluate, signal, options);
  if (!local.ok) return local;
  if (signal.aborted) return cancelled();
  const restored = source.restore(local.bytes);
  if (!validJoined(restored, plan)) return { ok: false, reason: "joined-evidence" } as const;
  const part = await densePart(plan.output.id, { bytes: restored.bytes, volumeMm3: restored.volumeMm3 });
  const retained = await retainedJoin(plan, key, options, local.bytes, local.union);
  if (signal.aborted) return cancelled();
  return { ok: true, plan, part, union: local.union, ...retained,
    reservation: localReservation(reservation, retainedBytes, retentionBytes),
    work: { source: source.work, restored: restored.work, operandBytes: operands.map(p => p.size) } } as const;
}

/** Caller authorizes and disposes the local evaluation, and owns result adoption. */
export async function joinDense(
  inputs: DenseInputs, request: DenseJoinPlan, limits: DenseJoinLimits, evaluate: Evaluate, signal: AbortSignal,
  options?: DenseLocalOptions,
) {
  return guardedDense(async () => {
    const admitted = denseRequest(inputs, request, limits, denseJoinLimits, validJoin);
    if (!admitted.ok) return admitted;
    const retention = snapshotLocal(options, admitted.plan, admitted.budget, Math.min(admitted.budget.resultBytes, maxMeshBytes));
    return retention.ok ? join(admitted.inputs, admitted.plan, retention.budget, evaluate, signal, retention) : retention;
  });
}
