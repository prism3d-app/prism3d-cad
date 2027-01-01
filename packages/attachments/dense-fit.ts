import { decodeMesh, maxFaces } from "../analysis/geometry.ts";
import { inspectionLimits } from "../analysis/packed.ts";
import {
  bindDense, denseLimits, densePart, denseRequest, guardedDense,
  type DenseInputs, type DenseLimits, type DenseSources,
} from "./dense-source.ts";
import { placeMesh, validAssemblyAxes, type AssemblyAxes } from "./dense-pose.ts";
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

async function fit(inputs: DenseInputs, plan: DenseFitPlan, budget: DenseFitLimits) {
  const bound = await bindDense(inputs, plan, budget, plan.attachment.maxFaces);
  if (!bound.ok) return bound;
  const { mount, figureBytes, reservation } = bound;
  const source = separateFoot(placeMesh(figureBytes, plan.assemblyAxes), plan.seam, { ...inspectionLimits,
    projectedPairs: budget.projectedPairs, candidatePairs: budget.candidatePairs });
  const mountBytes = placeMesh(new Uint8Array(await mount.data.arrayBuffer()), plan.assemblyAxes);
  const pair = fitFoot(decodeMesh(mountBytes, 0), source.foot, plan.seam, plan.attachment, mount.surfaceErrorMm);
  const figure = source.restore(pair.foot.bytes);
  const parts = [
    await densePart(plan.mount.id, pair.mount),
    await densePart(plan.figure.id, { ...pair.foot, bytes: figure.bytes, volumeMm3: figure.volumeMm3 }),
  ] as const;
  return { ok: true, plan, parts, reservation, clearanceLowerMm: pair.clearanceLowerMm,
    work: { source: source.work, restored: figure.work } } as const;
}

/** Worker-side proof only. The host still owns currency, approval and adoption. */
export async function fitDense(inputs: DenseInputs, request: DenseFitPlan, limits: DenseFitLimits) {
  return guardedDense(async () => {
    const admitted = denseRequest(inputs, request, limits, denseFitLimits, plan =>
      validLocalFit(plan.attachment) && validAssemblyAxes(plan.assemblyAxes));
    if (!admitted.ok) return admitted;
    return fit(admitted.inputs, admitted.plan, admitted.budget);
  });
}
