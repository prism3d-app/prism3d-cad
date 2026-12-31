import { maxFaces } from "../analysis/geometry.ts";
import { admitInspection, inspectionLimits, unchanged, validDigest, verifiedCopy } from "../analysis/packed.ts";
import type { PackedSurface } from "../analysis/query.ts";
import { fields } from "../evaluation/protocol.ts";
import {
  prepareJob, refuse, requestedDetail, type PackedSculptLimits, type Prepared, type SculptJob, type SculptRefusal,
} from "../sculpt/job.ts";
import { evaluateVerified, surface, type PackedSculptResult } from "../sculpt/packed.ts";
import { decoded, measurements, protectedSlots } from "./measure.ts";
import {
  checkedPlan, interfaceDigest, ProtectionError, requestDigest, snapshot, type PackedInterface, type ProtectionScope,
} from "./plan.ts";

export interface ProtectedJob {
  readonly edit: SculptJob;
  readonly baseline: PackedSurface;
  readonly plans: readonly PackedInterface[];
}

type Failure = SculptRefusal | { ok: false; reason: ProtectionError["reason"] };
type Cold = Extract<PackedSculptResult, { ok: true }>;
export type ProtectedResult = Failure | (Cold & {
  candidate: NonNullable<Cold["candidate"]>;
  scope: ProtectionScope;
  evidence: Awaited<ReturnType<typeof rebuild>>["evidence"];
});

function failure(error: unknown): Failure {
  if (error instanceof ProtectionError) return { ok: false, reason: error.reason };
  return refuse(error);
}

function reserve(source: PackedSurface, job: Prepared, gauge: boolean) {
  if (!fields(source, ["bytes", "errorMm", "sha256"]) || source.errorMm !== 0 || !validDigest(source.sha256)) {
    throw new ProtectionError("plan");
  }
  const admission = admitInspection(source.bytes, source.bytes.byteLength, inspectionLimits);
  if (!admission.ok || (gauge && admission.faces > maxFaces)) throw new ProtectionError("plan");
  job.charge("bytes", admission.bytes);
  job.charge("faces", admission.faces);
  job.charge("vertices", admission.vertices);
}

function reserveCandidate(job: Prepared) {
  const request = job.alternatives[0]!;
  const detail = requestedDetail(request);
  const n = detail && detail.kind !== "simplify" ? request.faces.length : 0;
  job.charge("faces", job.admission.faces + 2 * n);
  job.charge("vertices", job.admission.vertices + n);
  job.charge("bytes", job.admission.bytes + (detail ? job.admission.vertices * 4 : 0) + 40 * n);
}

function prepare(input: ProtectedJob, trusted: ProtectionScope, limits: PackedSculptLimits) {
  const { edit, baseline, plans } = input;
  const job = prepareJob(edit, limits);
  // Unlike a standalone cold sculpt, charge all surfaces together against
  // one inspection envelope, even when the caller allows more work.
  for (const key of ["bytes", "projectedPairs", "candidatePairs"] as const) {
    job.limits[key] = Math.min(job.limits[key], inspectionLimits[key]);
  }
  const scope = snapshot(trusted, edit);
  if (!fields(input, ["edit", "baseline", "plans"]) || baseline.sha256 !== scope.baselineSha256) {
    throw new ProtectionError("binding");
  }
  if (!Array.isArray(plans) || plans.length !== scope.required.length) throw new ProtectionError("plan");
  reserveCandidate(job);
  reserve(baseline, job, false);
  const checked = scope.required.map(({ name }, i) => {
    const plan = checkedPlan(plans[i]!, name);
    reserve(plan.gauge, job, true);
    return plan;
  });
  // Three measurements and the original lineage per plan, including IDs.
  job.charge("reportBytes", 2048 + 24_576 * checked.length);
  return { job, scope, checked };
}

export function admitProtectedSculpt(input: ProtectedJob, trusted: ProtectionScope, limits: PackedSculptLimits) {
  try {
    return { ok: true as const, work: prepare(input, trusted, limits).job.work };
  } catch (error) {
    return failure(error);
  }
}

type Ready = ReturnType<typeof prepare>;

async function checkDigests({ job, scope, checked }: Ready) {
  const { preview, required } = scope;
  if (await requestDigest(job, preview.invocation, preview.ordinal) !== preview.requestSha256) {
    throw new ProtectionError("binding");
  }
  for (const [i, plan] of checked.entries()) {
    if (await interfaceDigest(scope, plan) !== required[i]!.planSha256) throw new ProtectionError("plan");
  }
}

function view(read: () => PackedSurface | SculptJob["mask"]) {
  const source = read();
  const { bytes, sha256 } = source;
  return {
    copy: verifiedCopy(bytes, sha256),
    current(copy: Uint8Array) {
      if (read() !== source || source.bytes !== bytes || source.sha256 !== sha256) return false;
      if ("errorMm" in source && source.errorMm !== 0) return false;
      return unchanged(bytes, copy);
    },
  };
}

async function verified(input: ProtectedJob, ready: Ready) {
  const views = [
    view(() => input.edit.source), view(() => input.edit.mask), view(() => input.baseline),
    ...ready.checked.map((_, i) => view(() => input.plans[i]!.gauge)),
  ];
  const copies = await Promise.all(views.map(v => v.copy));
  function check() {
    if (input.edit.mask.sourceSha256 !== ready.scope.sourceSha256 || input.plans.length !== ready.checked.length) {
      throw new ProtectionError("binding");
    }
    if (views.some((v, i) => !copies[i] || !v.current(copies[i]!))) throw new ProtectionError("binding");
  }
  check();
  return { check, source: copies[0]!, mask: copies[1]!, baseline: copies[2]!, gauges: copies.slice(3) as Uint8Array[] };
}

async function rebuild(input: ProtectedJob, ready: Ready) {
  const { job, checked, scope } = ready;
  const { check, source, mask, baseline, gauges } = await verified(input, ready);
  await checkDigests(ready);
  check();
  const plans = checked.map((plan, i) => ({
    plan, gauge: surface(gauges[i]!, job), retainedFaces: scope.required[i]!.retainedFaces,
  }));
  const original = measurements(surface(baseline, job), plans, baseline, baseline, job);
  const result = await evaluateVerified(source, mask, job);
  check();
  const { candidate, patches } = result;
  const current = measurements(decoded(source, job), plans, baseline, source, job, true);
  protectedSlots(scope, patches[0]!.affectedFaces);
  if (!candidate || candidate.sha256 !== scope.preview.meshSha256) throw new ProtectionError("binding");
  const maskDigest = "mask" in candidate ? candidate.mask.sha256 : scope.maskSha256;
  if (maskDigest !== scope.preview.maskSha256) throw new ProtectionError("binding");
  const proposed = measurements(decoded(candidate.bytes, job), plans, baseline, candidate.bytes, job);
  const evidence = scope.required.map(({ name, planSha256 }, i) => ({
    name, planSha256, original: original[i]!, current: current[i]!, candidate: proposed[i]!,
  }));
  return { ...result, candidate, scope, evidence };
}

/** Cold evaluation only; no client patch, inferred plan set or saved worker handle. */
export async function rebuildProtectedSculpt(
  input: ProtectedJob, trusted: ProtectionScope, limits: PackedSculptLimits,
): Promise<ProtectedResult> {
  try {
    return await rebuild(input, prepare(input, trusted, limits));
  } catch (error) {
    return failure(error);
  }
}
