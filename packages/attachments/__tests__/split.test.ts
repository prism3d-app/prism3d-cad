import { expect, test } from "bun:test";
import { decodeMesh, distanceToMesh, inspectMesh, sectionMesh, type Point } from "@prism3d/cad/analysis";
import { splitForEnvelope, type SplitPlan, type SplitSource } from "@prism3d/cad/attachments";
import { createPrimitive } from "@prism3d/cad/polygon";
import { encodeMesh } from "../../analysis/geometry.ts";

const digest = (data: string | Uint8Array) => new Bun.CryptoHasher("sha256").update(data).digest("hex");
function fixture(reorder = false) {
  const box = createPrimitive({ kind: "box", sizeMm: [300, 40, 20] });
  const points = box.points.map(([x, y, z]): Point => x > 0 ? [x, y * 0.8 + 1, z * 0.75] : [x, y, z]);
  const indices = reorder ? [...box.indices.slice(6), ...box.indices.slice(0, 6)] : box.indices;
  const bytes = encodeMesh(points, indices);
  const binding = {
    bodyId: "beam", revision: "revision/2", sha256: digest(bytes),
    axis: { name: "split/centre", origin: [20, 1, 9], direction: [1, 0, 0] },
    negativeId: "left", positiveId: "right",
  } as const;
  const source: SplitSource = { ...binding, bytes, errorMm: 0 };
  const plan: SplitPlan = {
    ...binding, version: 1, widthMm: 8, heightMm: 4, depthMm: 6,
    clearanceMm: 0.2, minWallMm: 2, maxFaces: 64, envelopeMm: [176, 40, 20],
  };
  return { source, plan };
}

async function split({ source, plan } = fixture()) {
  const pair = await splitForEnvelope(source, plan);
  if (!pair.ok) throw Error(pair.reason);
  expect(pair.planSha256).toBe(digest(JSON.stringify(plan)));
  expect(pair.negative.id).toBe("left");
  expect(pair.positive.id).toBe("right");
  for (const part of [pair.negative, pair.positive]) {
    expect(digest(part.bytes)).toBe(part.sha256);
    expect(inspectMesh(decodeMesh(part.bytes, 0)).volumeMm3).toBe(part.volumeMm3);
    expect(part.wallLowerMm).toBeGreaterThanOrEqual(plan.minWallMm);
  }
  return pair;
}

test("recheck stored protrusion, socket and tapered roof, including exact envelope equality", async () => {
  const { negative, positive: socket, clearanceLowerMm } = await split();
  expect(negative.bounds.map(b => b.spanMm)).toEqual([176, 40, 20]);
  expect(socket.bounds[0]).toMatchObject({ low: 20, high: 150 });
  const section = sectionMesh(decodeMesh(negative.bytes, 0), { origin: [22, 0, 0], normal: [1, 0, 0] });
  expect(section.complete).toBe(true);
  const ends = section.segments.flatMap(s => [s.start, s.end]);
  expect(Math.min(...ends.map(p => p[1]))).toBe(-3);
  expect(Math.max(...ends.map(p => p[2]))).toBe(11);
  const mesh = decodeMesh(socket.bytes, 0);
  expect(distanceToMesh([26, 1, 9], mesh).distanceMm).toBeCloseTo(socket.depthMm - 6, 7);
  expect(distanceToMesh([23, 5, 9], mesh).distanceMm).toBeCloseTo(0.200125, 5);
  expect(socket.widthMm).toBeCloseTo(8.40025, 5);
  expect(socket.heightMm).toBeCloseTo(4.40025, 5);
  expect(clearanceLowerMm).toBeGreaterThanOrEqual(0.2);
  // Roof z = 17.5 - x/60; closest point to the top rear socket edge.
  const roof = 17.5 - (20 + socket.depthMm) / 60;
  expect(socket.wallLowerMm).toBeCloseTo((roof - 11.200125) / Math.hypot(1, 1 / 60), 5);
});

test("oversize reports extremes of both stored parts without leaking either mesh", async () => {
  const { source, plan } = fixture();
  const result = await splitForEnvelope(source, { ...plan, envelopeMm: [175, 30, 20] });
  if (result.ok || result.reason !== "oversize") throw Error("Expected envelope refusal");
  expect(Object.keys(result).sort()).toEqual(["conflicts", "ok", "reason"]);
  expect(result.conflicts).toHaveLength(3);
  expect(result.conflicts[0]).toMatchObject({ id: "left", side: "negative", axis: "x", low: -150, high: 26,
    spanMm: 176, allowedMm: 175, excessMm: 1, highVertex: expect.any(Number) });
  expect(result.conflicts[2]).toMatchObject({ id: "right", side: "positive", axis: "y" });
  expect(await split({ source, plan })).toEqual(await split());
});

test("orientation and named side survive face permutation, plane edit and allowance edit", async () => {
  const first = await split();
  const { source, plan } = fixture(true);
  const permuted = await split({ source, plan });
  expect(permuted.negative.volumeMm3).toBe(first.negative.volumeMm3);
  expect(permuted.positive.volumeMm3).toBe(first.positive.volumeMm3);
  expect(permuted.planSha256).not.toBe(first.planSha256);
  const axis = { ...plan.axis, origin: [10, 1, 9] as const };
  const moved = await split({ source: { ...source, axis }, plan: { ...plan, axis, clearanceMm: 0.4 } });
  expect(moved.negative.bounds[0]!.high).toBe(16);
  expect(moved.positive.depthMm).toBeCloseTo(6.400125, 5);
  expect(moved.clearanceLowerMm).toBeGreaterThanOrEqual(0.4);
});

test("reject stale, flipped or swapped bindings and keep the original on collapse or grazing cuts", async () => {
  const { source, plan } = fixture();
  const reversed = { ...plan.axis, direction: [-1, 0, 0] as const };
  const refuse = async (patch: Partial<SplitPlan>, reason: string) =>
    expect(await splitForEnvelope(source, { ...plan, ...patch })).toMatchObject({ ok: false, reason });
  await refuse({ axis: reversed }, "stale");
  await refuse({ revision: "old" }, "stale");
  await refuse({ positiveId: "left", negativeId: "right" }, "stale");
  await refuse({ positiveId: "left" }, "invalid-plan");
  await refuse({ clearanceMm: 0 }, "invalid-plan");
  await refuse({ maxFaces: 1025 }, "limit");
  await refuse({ maxFaces: 10 }, "limit");
  await refuse({ maxFaces: 32 }, "unsupported-cut");
  await refuse({ widthMm: 1e-10 }, "unsupported-cut");
  await refuse({ depthMm: 130 }, "unsupported-cut");
  await refuse({ minWallMm: 7 }, "unsupported-cut");
  for (const x of [150, 0.1]) {
    const axis = { ...plan.axis, origin: [x, 1, 9] as const };
    expect(await splitForEnvelope({ ...source, axis }, { ...plan, axis })).toEqual({ ok: false, reason: "unsupported-cut" });
  }
  expect(await splitForEnvelope({ ...source, errorMm: 0.001 }, plan)).toEqual({ ok: false, reason: "invalid-mesh" });
  expect(digest(source.bytes)).toBe(source.sha256);
  const copy = source.bytes.slice();
  const pending = splitForEnvelope({ ...source, bytes: copy }, plan);
  copy.fill(0);
  expect(await pending).toEqual({ ok: false, reason: "stale" });
  await split({ source, plan });
});

test("the source is a verified selected view; the worker snapshots the caller's sizing plan", async () => {
  const { source, plan } = fixture();
  const buffer = new Uint8Array(source.bytes.length + 20);
  buffer.set(source.bytes, 10);
  const bytes = buffer.subarray(10, buffer.length - 10);
  const request = { ...plan };
  const job = splitForEnvelope({ ...source, bytes }, request);
  request.depthMm = 12;
  const result = await job;
  if (!result.ok) throw Error(result.reason);
  expect(result.negative.depthMm).toBe(6);
  expect(result.planSha256).toBe(digest(JSON.stringify(plan)));
  bytes.fill(255, 8, 12);
  expect(await splitForEnvelope({ ...source, bytes }, plan)).toEqual({ ok: false, reason: "stale" });
  const sha256 = digest(bytes);
  expect(await splitForEnvelope({ ...source, bytes, sha256 }, { ...plan, sha256 }))
    .toEqual({ ok: false, reason: "invalid-mesh" });
});
