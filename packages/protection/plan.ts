import { validDigest } from "../analysis/packed.ts";
import type { PackedSurface } from "../analysis/query.ts";
import { fields, identifier, sha256 } from "../evaluation/protocol.ts";
import { prepareJob, type PackedSculptLimits, type SculptJob } from "../sculpt/job.ts";
import type { InterfacePlan } from "./index.ts";
import { anchorSeat } from "./seat.ts";

export type PackedInterface = Omit<InterfacePlan, "gauge"> & { readonly gauge: PackedSurface };
export const slabFaces = 512;

/** Independently retained by the host, never extracted from a candidate. */
export interface ProtectionScope {
  readonly body: string;
  readonly baselineGeneration: number;
  readonly baselineSha256: string;
  readonly generation: number;
  readonly sourceSha256: string;
  readonly maskSha256: string;
  readonly required: readonly {
    readonly name: string;
    readonly planSha256: string;
    /** Original IDs whose identity survived every intervening edit. */
    readonly retainedFaces: readonly number[];
  }[];
  readonly preview: {
    readonly invocation: string;
    readonly ordinal: number;
    readonly requestSha256: string;
    readonly meshSha256: string;
    readonly maskSha256: string;
  };
}

export class ProtectionError extends Error {
  readonly reason: "plan" | "binding" | "lineage" | "anchor" | "opening" | "clearance" | "threat";
  constructor(reason: ProtectionError["reason"]) {
    super(reason);
    this.reason = reason;
  }
}

// Only validated plain data reaches the digest. Preserve array order;
// object member insertion order must not distinguish equivalent plans.
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== "object") return value;
  return Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, item]) => [key, canonical(item)]);
}

function digest(value: unknown) {
  return sha256(new TextEncoder().encode(JSON.stringify(canonical(value))));
}

type Baseline = Pick<ProtectionScope, "body" | "baselineGeneration" | "baselineSha256">;

/** Pin at protection creation, not from a later submitted plan. */
export function interfaceDigest(scope: Baseline, plan: PackedInterface) {
  const { body, baselineGeneration, baselineSha256 } = scope;
  const { anchor, minClearanceMm, maxDeviationMm, gauge } = plan;
  return digest({
    version: "interface.v1", body, baselineGeneration, baselineSha256, anchor,
    minClearanceMm, maxDeviationMm, gaugeSha256: gauge.sha256,
  });
}

export function requestDigest(job: ReturnType<typeof prepareJob>, invocation: string, ordinal: number) {
  const request = job.alternatives.find(item => item.ordinal === ordinal);
  if (!request) throw new ProtectionError("binding");
  return digest({ ...job.identity, invocation, mode: "preview", request });
}

/** Bind the chosen ordinal of the trusted preview job, not a returned patch. */
export function previewDigest(job: SculptJob, limits: PackedSculptLimits, ordinal: number) {
  if (job.mode !== "preview") throw new ProtectionError("binding");
  return requestDigest(prepareJob(job, limits), job.invocation, ordinal);
}

function original(scope: ProtectionScope, job: SculptJob) {
  const { baselineGeneration, baselineSha256 } = scope;
  if (!Number.isSafeInteger(baselineGeneration) || baselineGeneration < 0 || baselineGeneration > job.generation) return false;
  if (baselineGeneration === job.generation && baselineSha256 !== job.source.sha256) return false;
  return validDigest(baselineSha256) && job.body === scope.body && job.generation === scope.generation;
}

function selected(scope: ProtectionScope, job: SculptJob) {
  const { preview } = scope;
  if (scope.sourceSha256 !== job.source.sha256 || scope.maskSha256 !== job.mask.sha256) return false;
  if (!identifier(preview.invocation) || preview.invocation === job.invocation) return false;
  return preview.ordinal === job.alternatives[0]!.ordinal &&
    [preview.requestSha256, preview.meshSha256, preview.maskSha256].every(validDigest);
}

function preserved(ids: readonly number[]) {
  if (!Array.isArray(ids) || !ids.length || ids.length > slabFaces) throw new ProtectionError("lineage");
  let last = -1;
  for (const id of ids) {
    if (!Number.isSafeInteger(id) || id <= last) throw new ProtectionError("lineage");
    last = id;
  }
  return [...ids];
}

function required(entry: ProtectionScope["required"][number], previous: string) {
  const { name, planSha256, retainedFaces } = entry;
  if (!identifier(name) || previous >= name || !validDigest(planSha256)) throw new ProtectionError("plan");
  return { name, planSha256, retainedFaces: preserved(retainedFaces) };
}

export function snapshot(scope: ProtectionScope, job: SculptJob): ProtectionScope {
  if (job.mode !== "rebuild" || !original(scope, job) || !selected(scope, job)) throw new ProtectionError("binding");
  const list = scope.required;
  if (!Array.isArray(list) || !list.length || list.length > 4) throw new ProtectionError("plan");
  const { body, baselineGeneration, baselineSha256, generation, sourceSha256, maskSha256, preview } = scope;
  const { invocation, ordinal, requestSha256, meshSha256 } = preview;
  return {
    body, baselineGeneration, baselineSha256, generation, sourceSha256, maskSha256,
    preview: { invocation, ordinal, requestSha256, meshSha256, maskSha256: preview.maskSha256 },
    required: Array.from(list, (item, i) => required(item, i ? list[i - 1]!.name : "")),
  };
}

function checkedAnchor(anchor: InterfacePlan["anchor"], name: string) {
  const keys = anchor.kind === "pocket" ? ["mouth", "diameterMm", "depthMm", "toleranceMm"] : ["origin"];
  if (!fields(anchor, ["kind", "name", "inward", ...keys]) || anchor.name !== name || !anchorSeat(anchor)) {
    throw new ProtectionError("plan");
  }
  return structuredClone(anchor);
}

export function checkedPlan(plan: PackedInterface, name: string) {
  const { anchor, gauge, minClearanceMm, maxDeviationMm } = plan;
  if (!fields(plan, ["anchor", "gauge", "minClearanceMm", "maxDeviationMm"])) throw new ProtectionError("plan");
  if (maxDeviationMm !== 0 || !Number.isFinite(minClearanceMm) || minClearanceMm < 0 || minClearanceMm > 1e6) {
    throw new ProtectionError("plan");
  }
  return { anchor: checkedAnchor(anchor, name), minClearanceMm, maxDeviationMm, gauge };
}
