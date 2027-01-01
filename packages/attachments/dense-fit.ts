import { decodeMesh, encodeMesh, maxFaces, type Mesh } from "../analysis/geometry.ts";
import { inspectionLimits } from "../analysis/packed.ts";
import { sha256 } from "../evaluation/protocol.ts";
import {
  bindDense, denseLimits, densePart, denseRequest, guardedDense,
  type DenseInputs, type DenseLimits, type DenseSources,
} from "./dense-source.ts";
import { placeMesh, validAssemblyAxes, type AssemblyAxes } from "./dense-pose.ts";
import {
  denseLocalKey, localMismatch, localReservation, readLocal, retainLocal, snapshotLocal, type DenseLocalOptions,
} from "./dense-local.ts";
import { fitFoot } from "./round-fit.ts";
import { separateFoot } from "./seam.ts";
import type { Attachment } from "./index.ts";

export const denseFitLimits = denseLimits;
export type DenseFitLimits = DenseLimits;

/** Exact sources and a host-selected conversion, before optional assembly. */
export interface DenseFitPlan extends DenseSources {
  /** Rotate both private packed inputs. The seat and collar are named
   * in the resulting assembled design millimetres. */
  readonly assemblyAxes?: AssemblyAxes;
  readonly attachment: Attachment;
}

function validLocalFit(attachment: Attachment) {
  const faces = attachment?.maxFaces;
  return ["pin", "magnets"].includes(attachment?.kind) && Number.isSafeInteger(faces) && faces >= 1 && faces <= maxFaces;
}

function attachmentControls(plan: DenseFitPlan) {
  const { axis, kind, sides, depthMm, diameterMm, clearanceMm, minWallMm, maxFaces } = plan.attachment;
  return [plan.assemblyAxes ?? null, [axis.name, axis.origin, axis.direction],
    kind, sides, depthMm, diameterMm, clearanceMm, minWallMm, maxFaces];
}

async function fitKey(plan: DenseFitPlan, options: DenseLocalOptions, mountBytes: Uint8Array<ArrayBuffer>, foot: Mesh) {
  const operands = [await sha256(mountBytes), await sha256(encodeMesh(foot.points, foot.indices))] as const;
  return denseLocalKey(plan, options, operands, "fit", attachmentControls(plan));
}

function cappedPartBytes(plan: DenseFitPlan) {
  return 8 + 48 * plan.attachment.maxFaces;
}

async function fitLocal(plan: DenseFitPlan, options: DenseLocalOptions | undefined, mount: Uint8Array<ArrayBuffer>, foot: Mesh) {
  if (!options) return { ok: true } as const;
  const key = await fitKey(plan, options, mount, foot);
  if (!options.prior) return { ok: true, key } as const;
  const parts = await readLocal(options.prior, key, [plan.mount.id, plan.figure.id], cappedPartBytes(plan));
  return parts ? { ok: true, key, parts: [parts[0]!, parts[1]!] as const } as const : localMismatch;
}

async function retainedFit(plan: DenseFitPlan, options: DenseLocalOptions | undefined, key: string | undefined,
  pair: ReturnType<typeof fitFoot>) {
  if (!key) return {};
  const retained = await retainLocal(plan, key, [
    { id: plan.mount.id, bytes: pair.mount.bytes, stock: pair.layouts[0] },
    { id: plan.figure.id, bytes: pair.foot.bytes, stock: pair.layouts[1] },
  ], options?.prior?.approved);
  return { retained };
}

async function fit(
  inputs: DenseInputs, plan: DenseFitPlan, retention: Extract<ReturnType<typeof snapshotLocal<DenseFitLimits>>, { ok: true }>,
) {
  const { budget, options, retainedBytes, retentionBytes } = retention;
  const bound = await bindDense(inputs, plan, budget, plan.attachment.maxFaces);
  if (!bound.ok) return bound;
  const { mount, figureBytes, reservation } = bound;
  const source = separateFoot(placeMesh(figureBytes, plan.assemblyAxes), plan.seam, { ...inspectionLimits,
    projectedPairs: budget.projectedPairs, candidatePairs: budget.candidatePairs });
  const mountBytes = placeMesh(new Uint8Array(await mount.data.arrayBuffer()), plan.assemblyAxes);
  const local = await fitLocal(plan, options, mountBytes, source.foot);
  if (!local.ok) return local;
  const pair = fitFoot(decodeMesh(mountBytes, 0), source.foot, plan.seam, plan.attachment, mount.surfaceErrorMm,
    local.parts);
  const figure = source.restore(pair.foot.bytes);
  const parts = [
    await densePart(plan.mount.id, pair.mount),
    await densePart(plan.figure.id, { ...pair.foot, bytes: figure.bytes, volumeMm3: figure.volumeMm3 }),
  ] as const;
  return { ok: true, plan, parts, ...await retainedFit(plan, options, local.key, pair), clearanceLowerMm: pair.clearanceLowerMm,
    reservation: localReservation(reservation, retainedBytes, retentionBytes),
    work: { source: source.work, restored: figure.work } } as const;
}

/** Worker-side proof only. The host still owns currency, approval and adoption. */
export async function fitDense(inputs: DenseInputs, request: DenseFitPlan, limits: DenseFitLimits, options?: DenseLocalOptions) {
  return guardedDense(async () => {
    const admitted = denseRequest(inputs, request, limits, denseFitLimits, plan =>
      validLocalFit(plan.attachment) && validAssemblyAxes(plan.assemblyAxes));
    if (!admitted.ok) return admitted;
    const retention = snapshotLocal(options, admitted.plan, admitted.budget, 2 * cappedPartBytes(admitted.plan));
    return retention.ok ? fit(admitted.inputs, admitted.plan, retention) : retention;
  });
}
