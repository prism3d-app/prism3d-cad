import { expect, test } from "bun:test";
import { createPrimitive } from "@prism3d/cad/polygon";
import { decodeMesh, type Mesh, type Point } from "@prism3d/cad/analysis";
import { sculptLimits, sculptPackedMesh, type PackedEdit, type SculptJob } from "@prism3d/cad/sculpt";
import {
  admitProtectedSculpt, checkInterface, interfaceDigest, previewDigest, rebuildProtectedSculpt,
  type InterfacePlan, type PackedInterface, type ProtectedJob, type ProtectionScope,
} from "@prism3d/cad/protection";
import { encodeMesh } from "../../analysis/geometry.ts";
import { stock, opening } from "../../manufacturing/__tests__/fixture.ts";

const digest = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
function pack(mesh: Mesh) {
  const bytes = encodeMesh(mesh.points, mesh.indices);
  return { bytes, sha256: digest(bytes), errorMm: 0 };
}

function box(sizeMm: Point, offset: Point): Mesh {
  const body = createPrimitive({ kind: "box", sizeMm });
  return { ...body, points: body.points.map(([x, y, z]) => [x + offset[0], y + offset[1], z + offset[2]]) };
}

const block = box([6, 6, 6], [0, 0, 0]);
const seat: InterfacePlan = {
  anchor: { kind: "seat", name: "base/seat", origin: [0, 0, 0], inward: [0, 0, 1] },
  gauge: box([2, 2, 2], [0, 0, -2.5]), minClearanceMm: 0.49, maxDeviationMm: 0,
};
const pocket: InterfacePlan = {
  ...seat, anchor: { kind: "pocket", ...opening(1) }, gauge: box([2, 2, 3], [0, 0, -1.5]),
};
const original = stock(1);
const miniature = decodeMesh(encodeMesh(Array.from({ length: original.xyz.length / 3 }, (_, i) =>
  [original.xyz[3 * i]!, original.xyz[3 * i + 1]!, original.xyz[3 * i + 2]!]), original.indices), 0);

function grab(mesh: Mesh, centresMm: Point[], deltaMm: Point, mirror = false): PackedEdit {
  return {
    ordinal: 8, faces: Array.from({ length: mesh.indices.length / 3 }, (_, i) => i),
    stroke: {
      brush: { kind: "grab", deltaMm }, centresMm, radiusMm: 0.25, strength: 1, falloff: "linear",
      symmetry: mirror ? "mirror-x" : "none", detail: null,
    },
  };
}

const remote = grab(block, [[3, 3, 6]], [0, 0, 0.125]);
const limits = { ...sculptLimits, maxMoveMm: 1 };

async function host(mesh = block, plans = [seat], request = remote, masked: number[] = []) {
  const baseline = pack(mesh);
  const weights = new Float32Array(mesh.points.length);
  for (const id of masked) weights[id] = 1;
  const bytes = new Uint8Array(weights.buffer);
  const mask = { format: "mask.f32le.v1" as const, bytes, sourceSha256: baseline.sha256, sha256: digest(bytes) };
  const edit: SculptJob = {
    version: "sculpt.v1", space: "design", units: "mm", invocation: "cold", generation: 3, body: "figure",
    source: pack(mesh), mask, mode: "rebuild", alternatives: [request],
  };
  const selected = { ...edit, mode: "preview" as const, invocation: "warm" };
  const cold = await sculptPackedMesh(edit, limits);
  if (!cold.ok || !cold.candidate) throw new Error("Expected viable unprotected alternative");
  const scope = {
    body: edit.body, baselineGeneration: 2, baselineSha256: baseline.sha256,
    generation: edit.generation, sourceSha256: edit.source.sha256, maskSha256: mask.sha256,
    preview: {
      invocation: selected.invocation, ordinal: request.ordinal,
      requestSha256: await previewDigest(selected, limits, request.ordinal),
      meshSha256: cold.candidate.sha256, maskSha256: cold.candidate.mask?.sha256 ?? mask.sha256,
    },
  };
  const packed: PackedInterface[] = plans.map(plan => ({ ...plan, gauge: pack(plan.gauge) }));
  const required = await Promise.all(packed.map(async (plan, i) => {
    const checked = checkInterface({ ...plans[i]!, minClearanceMm: 0, gauge: seat.gauge }, mesh, mesh);
    const retainedFaces = checked.ok ? checked.reference.faces.sort((a, b) => a - b) : [0];
    return { name: plan.anchor.name, planSha256: await interfaceDigest(scope, plan), retainedFaces };
  }));
  return { input: { edit, baseline, plans: packed }, trusted: { ...scope, required } };
}

async function run(input: ProtectedJob, scope: ProtectionScope) {
  return rebuildProtectedSculpt(input, scope, limits);
}

test("independently verify original, current and cold opening, clearance and exact mask binding", async () => {
  const request = grab(miniature, [[0, 0, 4]], [0, 0, 0.25]);
  const { input, trusted } = await host(miniature, [pocket], request);
  const saved = structuredClone({ input, trusted });
  const result = await run(input, trusted);
  if (!result.ok) throw new Error(result.reason);
  const proof = result.evidence[0]!;
  for (const evidence of [proof.original, proof.current, proof.candidate]) {
    expect(evidence.clearance.distanceMm).toBe(0.5);
    expect(evidence.opening!.measuredDiameterMm).toBeCloseTo(6.2 * Math.cos(Math.PI / 32), 5);
    expect(evidence.faces).toEqual(trusted.required[0]!.retainedFaces);
  }
  expect(result.candidate.sha256).toBe(trusted.preview.meshSha256);
  expect({ input, trusted }).toEqual(saved);
});

test("reject same-name substitution, omission, duplicate plans, broken continuity and stale selection", async () => {
  const second = { ...seat, anchor: { ...seat.anchor, name: "second" } };
  const { input, trusted } = await host(block, [seat, second]);
  expect((await run(input, trusted)).ok).toBe(true);
  const [a, b] = input.plans as [PackedInterface, PackedInterface];
  const substituted = { ...a, gauge: pack(box([2, 2, 2], [0, 0, -3])) };
  for (const plans of [[a], [a, a], [b, a], [substituted, b], [{ ...a, minClearanceMm: 0 }, b]]) {
    expect(await run({ ...input, plans }, trusted)).toEqual({ ok: false, reason: "plan" });
  }
  const missing = { ...trusted.required[0]!, retainedFaces: [0] };
  expect(await run(input, { ...trusted, required: [missing, trusted.required[1]!] }))
    .toEqual({ ok: false, reason: "lineage" });
  for (const changes of [
    { body: "another" }, { generation: 4 }, { baselineSha256: "0".repeat(64) }, { baselineGeneration: 5 },
    { sourceSha256: "1".repeat(64) }, { maskSha256: "2".repeat(64) },
  ]) expect(await run(input, { ...trusted, ...changes })).toEqual({ ok: false, reason: "binding" });
  for (const changes of [
    { invocation: "cold" }, { ordinal: 0 }, { requestSha256: "1".repeat(64) },
    { meshSha256: "2".repeat(64) }, { maskSha256: "3".repeat(64) },
  ]) expect(await run(input, { ...trusted, preview: { ...trusted.preview, ...changes } }))
    .toEqual({ ok: false, reason: "binding" });
  const altered = { ...input.edit, alternatives: [{ ...remote, faces: [2, 3] }] };
  expect(await run({ ...input, edit: altered }, trusted)).toEqual({ ok: false, reason: "binding" });
});

test("reject pre-existing protected damage, coplanar slot reuse and retained coordinates with changed bytes", async () => {
  const { input, trusted } = await host();
  const changed = input.edit.source.bytes;
  for (const x of [-3.25, -3]) {
    const copy = changed.slice();
    const view = new DataView(copy.buffer);
    view.setFloat32(8, x, true);
    if (x === -3) view.setFloat32(16, -0, true);
    const sha256 = digest(copy);
    const edit = { ...input.edit, source: { bytes: copy, sha256, errorMm: 0 }, mask: { ...input.edit.mask, sourceSha256: sha256 } };
    const selected = { ...edit, invocation: "warm", mode: "preview" as const };
    const preview = { ...trusted.preview, requestSha256: await previewDigest(selected, limits, 8) };
    expect(await run({ ...input, edit }, { ...trusted, sourceSha256: sha256, preview })).toEqual({ ok: false, reason: "lineage" });
  }
  const split = await host(block, [seat], { ordinal: 1, faces: [0], detail: { kind: "subdivide", maxDeviationMm: 0 } });
  expect(await run(split.input, split.trusted)).toEqual({ ok: false, reason: "lineage" });
});

test("masked or mirrored swept threats cannot hide behind a clean endpoint", async () => {
  const shifted = box([6, 6, 6], [10, 0, 0]);
  const plan = { ...seat, anchor: { kind: "seat" as const, name: "seat", origin: [10, 0, 0] as const, inward: [0, 0, 1] as const },
    gauge: box([2, 2, 2], [10, 0, -2.5]) };
  for (const centres of [
    [[-13, 3, 0], [13, 3, 6]], [[10, 0, -1], [10, 0, 2], [13, 3, 6]],
  ] as Point[][]) {
    const { input, trusted } = await host(shifted, [plan], grab(shifted, centres, [0, 0, 0.05], true), [0, 1, 2, 3]);
    expect(await run(input, trusted)).toEqual({ ok: false, reason: "threat" });
  }
  const { input, trusted } = await host();
  expect((await run(input, trusted)).ok).toBe(true);
});

test("containment and an unprotected wall becoming the closest gauge surface both refuse", async () => {
  const gauges = [box([1, 1, 1], [0, 0, 2]), box([12, 12, 12], [0, 0, -2])];
  for (const gauge of gauges) {
    const { input, trusted } = await host(block, [{ ...seat, gauge }]);
    expect(await run(input, trusted)).toEqual({ ok: false, reason: "clearance" });
  }
  const plan = { ...seat, gauge: box([2, 2, 5], [4.5, 1, -1]) };
  const request = grab(block, [[3, 3, 6]], [0.375, 0, 0]);
  const { input, trusted } = await host(block, [plan], request);
  expect(await run(input, trusted)).toEqual({ ok: false, reason: "clearance" });
  const { input: valid, trusted: looser } = await host(block, [{ ...plan, minClearanceMm: 0.1 }], request);
  const measured = await run(valid, looser);
  if (!measured.ok) throw new Error(measured.reason);
  const { original, candidate } = measured.evidence[0]!;
  expect(candidate.clearance.distanceMm).toBeLessThan(original.clearance.distanceMm);
  expect(original.faces).not.toContain(candidate.clearance.faceB);
});

test("an unrelated sloping stock triangle cannot hide behind a valid cylindrical wall", async () => {
  const obstructed = { ...miniature, points: miniature.points.map((p, i): Point => i === 2 ? [3.11, 0, 0] : p) };
  const request = grab(obstructed, [[0, 0, 4]], [0, 0, 0.25]);
  const { input, trusted } = await host(obstructed, [pocket], request);
  expect(await run(input, trusted)).toEqual({ ok: false, reason: "opening" });
});

test("reject an unsupported plan, an invalid original and stale gauge or mask during hashing", async () => {
  const { input, trusted } = await host();
  const plans = [{ ...input.plans[0]!, maxDeviationMm: 1 }];
  expect(admitProtectedSculpt({ ...input, plans }, trusted, limits)).toEqual({ ok: false, reason: "plan" });
  const baseline = { ...input.baseline, errorMm: 0.01 };
  expect(admitProtectedSculpt({ ...input, baseline }, trusted, limits)).toEqual({ ok: false, reason: "plan" });
  const dropped = { ...trusted, required: [{ ...trusted.required[0]!, retainedFaces: [] }] };
  expect(admitProtectedSculpt(input, dropped, limits)).toEqual({ ok: false, reason: "lineage" });
  const replaced = structuredClone(input);
  const pending = run(replaced, trusted);
  replaced.plans[0] = structuredClone(input.plans[0]!);
  expect(await pending).toEqual({ ok: false, reason: "binding" });
  const altered = run(input, trusted);
  input.edit.mask.bytes[0] = 1;
  expect(await altered).toEqual({ ok: false, reason: "binding" });
});

test("a genuine later generation can retain the seat, but a lost reference stays lost after exact restoration", async () => {
  const { input, trusted } = await host();
  const previous = await run(input, trusted);
  if (!previous.ok) throw new Error(previous.reason);
  const source = { ...previous.candidate, errorMm: 0 };
  const next = { ...input.edit, source, generation: 4, invocation: "next",
    mask: { ...input.edit.mask, sourceSha256: source.sha256 } };
  const preview = { ...next, invocation: "next-preview", mode: "preview" as const };
  const cold = await sculptPackedMesh(next, limits);
  if (!cold.ok || !cold.candidate) throw new Error("Missing next generation");
  const scope = {
    ...trusted, sourceSha256: source.sha256, generation: 4,
    preview: { ...trusted.preview, invocation: preview.invocation, meshSha256: cold.candidate.sha256,
      requestSha256: await previewDigest(preview, limits, 8) },
  };
  const nextInput = { ...input, edit: next };
  expect((await run(nextInput, scope)).ok).toBe(true);
  const reused = { ...scope.required[0]!, retainedFaces: [0, 0] };
  expect(await run(nextInput, { ...scope, required: [reused] })).toEqual({ ok: false, reason: "lineage" });
  expect(await run(nextInput, { ...scope, required: [] })).toEqual({ ok: false, reason: "plan" });
  expect(await run(nextInput, { ...scope, baselineGeneration: 4 })).toEqual({ ok: false, reason: "binding" });
});

test("reject direct pocket contact before any candidate escapes, with and without a brush mask", async () => {
  const motion = grab(miniature, [[0, 0, 4], [0, 0, 2]], [0, 0, 0.05]);
  for (const masked of [[], [1]]) {
    const { input, trusted } = await host(miniature, [pocket], motion, masked);
    expect(await run(input, trusted)).toEqual({ ok: false, reason: "threat" });
  }
});

test("preflight refuses before copying when full operands together exceed inspection ceilings", async () => {
  const { input, trusted } = await host();
  const faces = 40_000;
  const bytes = new Uint8Array(8 + 12 * (3 + faces));
  new Uint32Array(bytes.buffer, 0, 2).set([3, faces]);
  const source = { ...input.edit.source, bytes };
  const mask = { ...input.edit.mask, bytes: new Uint8Array(12) };
  const combined = { ...input, baseline: source, edit: { ...input.edit, source, mask } };
  expect(admitProtectedSculpt(combined, trusted, limits)).toEqual({ ok: false, reason: "limit", limit: "faces" });
  const bad = { ...input.plans[0]!, gauge: { ...source, errorMm: 1 } };
  expect(admitProtectedSculpt({ ...input, plans: [bad] }, trusted, limits)).toEqual({ ok: false, reason: "plan" });
});

test("one shared budget covers the original, current, rebuilt, all gauges and combined evidence", async () => {
  const { input, trusted } = await host();
  const admitted = admitProtectedSculpt(input, trusted, limits);
  if (!admitted.ok) throw new Error(admitted.reason);
  expect(admitted.work.faces).toBe(48);
  for (const key of ["faces", "vertices", "bytes", "reportBytes"] as const) {
    const low = { ...limits, [key]: admitted.work[key] - 1 };
    expect(admitProtectedSculpt(input, trusted, low)).toEqual({ ok: false, reason: "limit", limit: key });
  }
  const result = await run(input, trusted);
  if (!result.ok) throw new Error(result.reason);
  for (const key of ["nodes", "candidates", "projectedPairs", "candidatePairs"] as const) {
    const low = { ...limits, [key]: result.work[key] - 1 };
    expect(await rebuildProtectedSculpt(input, trusted, low)).toEqual({ ok: false, reason: "limit", limit: key });
  }
  const mutated = structuredClone(input);
  const pending = run(mutated, trusted);
  mutated.baseline.bytes[8] = 3;
  expect(await pending).toEqual({ ok: false, reason: "binding" });
  expect((await run(input, trusted)).ok).toBe(true);
});
