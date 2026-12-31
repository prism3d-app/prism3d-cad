import { createPrimitive } from "@prism3d/cad/polygon";
import type { Point } from "@prism3d/cad/analysis";
import {
  admitProtectedSculpt, interfaceDigest, previewDigest, type PackedInterface, type ProtectedJob,
  type ProtectedResult, type ProtectionScope,
} from "@prism3d/cad/protection";
import { sculptLimits, type SculptJob, type StrokeRequest } from "@prism3d/cad/sculpt";
import { checked, retained, same } from "./dense-brush.ts";
import { digest, dispatch } from "./dense.ts";
import { profile } from "./dense-fixtures.ts";

const sides = 32, rings = 375, slot = 2 * 108;
export const limits = { ...sculptLimits, maxMoveMm: 0.1 };

async function packed(points: readonly Point[], ids: readonly number[]) {
  const bytes = new Uint8Array(8 + points.length * 12 + ids.length * 4);
  new Uint32Array(bytes.buffer, 0, 2).set([points.length, ids.length / 3]);
  new Float32Array(bytes.buffer, 8, points.length * 3).set(points.flat());
  new Uint32Array(bytes.buffer, 8 + points.length * 12).set(ids);
  return { bytes, sha256: await digest(bytes), errorMm: 0 };
}

// Original dense loft. The annular seat, pocket sides and backing are
// authored records, not a region nominated by the worker under test.
async function figure() {
  const points: Point[] = [[0, 0, 36], [0, 0, 0.25]];
  const ids: number[] = [], retainedFaces: number[] = [];
  const stride = rings + 2;
  for (let i = 0; i < sides; i++) {
    const angle = i * 2 * Math.PI / sides;
    const point = (r: number, z: number): Point => [r * Math.cos(angle), r * Math.sin(angle), z];
    for (let j = 0; j < rings; j++) {
      const t = j / (rings - 1);
      points.push(point(profile(t, true) * (1 + 0.09 * Math.cos(3 * angle)), t * 36));
    }
    points.push(point(0.5, 0), point(0.5, 0.25));
    const a = 2 + i * stride, b = 2 + (i + 1) % sides * stride;
    for (let j = 0; j < rings - 1; j++) ids.push(a + j, b + j, b + j + 1, a + j, b + j + 1, a + j + 1);
    ids.push(0, a + rings - 1, b + rings - 1);
    const m = a + rings, n = b + rings;
    for (let f = 0; f < 5; f++) retainedFaces.push(ids.length / 3 + f);
    ids.push(a, m, n, a, n, b, m, m + 1, n + 1, m, n + 1, n, 1, n + 1, m + 1);
  }
  return { source: await packed(points, ids), retainedFaces, points, ids };
}

async function plan(): Promise<PackedInterface> {
  const box = createPrimitive({ kind: "box", sizeMm: [0.25, 0.25, 0.5] });
  return {
    anchor: {
      kind: "pocket", name: "figure/pin", mouth: [0, 0, 0], inward: [0, 0, 1],
      diameterMm: 1, depthMm: 0.25, toleranceMm: 0.01,
    },
    gauge: await packed(box.points.map(([x, y, z]) => [x, y, z - 0.375]), box.indices),
    minClearanceMm: 0.124, maxDeviationMm: 0,
  };
}

export async function invoke(input: ProtectedJob, trusted: ProtectionScope, cancel = false) {
  const start = performance.now();
  const admission = admitProtectedSculpt(input, trusted, limits);
  if (!admission.ok) throw new Error(admission.reason);
  const copyStart = performance.now();
  const copy = structuredClone(input);
  const copyMs = performance.now() - copyStart;
  const buffers = [copy.baseline, copy.edit.source, copy.edit.mask, ...copy.plans.map(p => p.gauge)]
    .map(s => s.bytes.buffer as ArrayBuffer);
  const sentBytes = buffers.reduce((sum, b) => sum + b.byteLength, 0);
  const sent = performance.now();
  const response = await dispatch<ProtectedResult>({ protected: copy, trusted, limits }, buffers, cancel, 90_000);
  const dispatchMs = performance.now() - sent;
  for (const s of [input.baseline, input.edit.source, input.edit.mask, ...input.plans.map(p => p.gauge)]) {
    if (await digest(s.bytes as Uint8Array<ArrayBuffer>) !== s.sha256) throw new Error("Changed protected input");
  }
  return { response, elapsedMs: performance.now() - start, copyMs, sentBytes, dispatchMs };
}

// Independently materialize the selected preview before the cold job.
// This fixture admits one identified split, and no other change.
async function expected(job: SculptJob, original: PocketFigure) {
  const { patches } = await checked(job);
  const patch = patches[0]!;
  if (patch.correspondence !== "split" || patch.fans.length !== 1 || patch.positions.length) {
    throw new Error("Unexpected preview");
  }
  const fan = patch.fans[0]!;
  const ids = [...original.ids];
  const [a, b, c] = ids.slice(3 * slot, 3 * slot + 3) as [number, number, number];
  const m = original.points.length;
  if (fan.slot !== slot || fan.centre !== m || fan.weight !== 0) throw new Error("Lost lineage");
  ids[slot * 3 + 2] = m;
  ids.push(b, c, m, c, a, m);
  const mesh = await packed([...original.points, fan.point], ids);
  const mask = new Uint8Array(4 * (m + 1));
  mask.set(job.mask.bytes);
  return { patches, meshSha256: mesh.sha256, maskSha256: await digest(mask) };
}

function stroke({ points, ids }: PocketFigure): StrokeRequest {
  const axis = (i: number) => Math.fround(ids.slice(3 * slot, 3 * slot + 3)
    .reduce((s, id) => s + Math.fround(points[id]![i]!), 0) / 3);
  return {
    ordinal: 9, faces: [slot], stroke: {
      centresMm: [[axis(0), axis(1), axis(2)]], radiusMm: 0.05, strength: 1,
      brush: { kind: "draw", direction: [1, 0, 0], heightMm: 0.001 },
      falloff: "linear", symmetry: "none", detail: { splitAboveMm2: 0.0001, maxDeviationMm: 1e-5 },
    },
  };
}

export type PocketFigure = Awaited<ReturnType<typeof figure>>;

export async function pocketSource(makeRequest = stroke) {
  const original = await figure();
  const request = makeRequest(original);
  const { source, retainedFaces, points, ids } = original;
  const weights = new Float32Array(points.length);
  for (const face of retainedFaces) for (const id of ids.slice(3 * face, 3 * face + 3)) weights[id] = 1;
  const bytes = new Uint8Array(weights.buffer);
  const preview: SculptJob = {
    body: "miniature", generation: 1, invocation: "selected", version: "sculpt.v1", space: "design", units: "mm",
    mode: "preview", source, alternatives: [request],
    mask: { format: "mask.f32le.v1", bytes, sha256: await digest(bytes), sourceSha256: source.sha256 },
  };
  const pin = await plan();
  const baseline = { body: preview.body, baselineGeneration: 1, baselineSha256: source.sha256 };
  const required = [{ name: pin.anchor.name, retainedFaces: [...retainedFaces], planSha256: await interfaceDigest(baseline, pin) }];
  const requestSha256 = await previewDigest(preview, limits, request.ordinal);
  return { original, preview, pin, baseline, required, request, requestSha256 };
}

export type PocketSource = Awaited<ReturnType<typeof pocketSource>>;

export function bindPocket(
  { preview, pin, baseline, required, request, requestSha256 }: PocketSource,
  selected: Awaited<ReturnType<typeof expected>>,
) {
  const { source } = preview;
  const trusted: ProtectionScope = {
    ...baseline, generation: preview.generation, sourceSha256: source.sha256, maskSha256: preview.mask.sha256,
    required,
    preview: {
      invocation: preview.invocation, ordinal: request.ordinal, meshSha256: selected.meshSha256,
      maskSha256: selected.maskSha256, requestSha256,
    },
  };
  const input: ProtectedJob = {
    edit: { ...preview, mode: "rebuild", invocation: "retry" },
    baseline: { ...source, bytes: source.bytes.slice() }, plans: [pin],
  };
  return { input, trusted, request, selected };
}

type Prepared = ReturnType<typeof bindPocket>;
type Accepted = Extract<ProtectedResult, { ok: true }>;

async function checkCandidate({ input, selected }: Prepared, candidate: Accepted["candidate"]) {
  const expectedMask = selected.patches[0]!.correspondence !== "identity";
  if (expectedMask !== Boolean(candidate.mask)) throw new Error("Wrong mask correspondence");
  const mask = candidate.mask ?? input.edit.mask;
  for (const [record, sha] of [[candidate, selected.meshSha256], [mask, selected.maskSha256]] as const) {
    if (record.sha256 !== sha || await digest(record.bytes as Uint8Array<ArrayBuffer>) !== sha) {
      throw new Error("Wrong candidate");
    }
  }
}

export async function checkReply(prepared: Prepared, reply: Accepted) {
  const { input, trusted, selected } = prepared;
  const { source, mask, alternatives, ...identity } = input.edit;
  const binding = {
    ...identity, sourceSha256: source.sha256, maskSha256: mask.sha256, maskFormat: mask.format, maxMoveMm: limits.maxMoveMm,
  };
  if (!same(reply.scope, trusted) || !same(reply.binding, binding) || !same(reply.patches, selected.patches)) {
    throw new Error("Stale protected result");
  }
  const plans = reply.evidence.map(({ name, planSha256, original, current, candidate }) => {
    if (!same(original.faces, current.faces) || !same(original.faces, candidate.faces)) throw Error("Lost protected faces");
    return { name, planSha256, retainedFaces: original.faces };
  });
  if (!same(plans, trusted.required) || !same(alternatives[0], reply.patches[0]!.request)) throw new Error("Lost evidence");
  await checkCandidate(prepared, reply.candidate);
}

export async function pocket() {
  const host = await pocketSource();
  const prepared = bindPocket(host, await expected(host.preview, host.original));
  const { input, trusted, request } = prepared;
  const verifyUndo = retained(input.edit);
  const cancelled = await invoke({ ...input, edit: { ...input.edit, invocation: "cancel" } }, trusted, true);
  if (cancelled.response !== "cancelled") throw new Error("Cancellation failed");
  const recovery = performance.now();
  const crossing = await crossingCheck(input, trusted, request, [[0.5, 0, 0]], "cross");
  const start = performance.now();
  const { response, dispatchMs, copyMs, sentBytes } = await invoke(input, trusted);
  if (response === "cancelled" || !response.result.ok) throw new Error(JSON.stringify(response));
  await checkReply(prepared, response.result);
  const done = performance.now();
  const { evidence, work, timing, candidate } = response.result;
  return {
    ...await verifyUndo(), cancelMs: cancelled.elapsedMs, recoveryMs: done - recovery, crossing, evidence, work,
    replyBytes: response.replyBytes, elapsedMs: done - start, copyMs, sentBytes, ...timing,
    inspectionMs: response.inspectionMs, transferMs: dispatchMs - response.inspectionMs,
    candidate: candidate.sha256, candidateMask: candidate.mask!.sha256, plan: trusted.required[0]!.planSha256,
  };
}

export async function crossingCheck(
  input: ProtectedJob, trusted: ProtectionScope, request: StrokeRequest, extra: Point[], invocation: string,
) {
  const stroke = { ...request.stroke, centresMm: [...request.stroke.centresMm, ...extra] };
  const edit = { ...input.edit, invocation, alternatives: [{ ...request, stroke }] };
  const preview = { ...edit, mode: "preview" as const, invocation: `${invocation}-preview` };
  const requestSha256 = await previewDigest(preview, limits, request.ordinal);
  const selection = { ...trusted.preview, invocation: preview.invocation, requestSha256 };
  const { response } = await invoke({ ...input, edit }, { ...trusted, preview: selection });
  if (response === "cancelled" || response.result.ok) throw new Error("Expected protected refusal");
  return response.result;
}
