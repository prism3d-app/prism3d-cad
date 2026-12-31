import { expect, test } from "bun:test";
import {
  compareCorrection, decodeMesh, printability, type CorrectionPlan, type PackedSurface, type Point,
} from "@prism3d/cad/analysis";
import { createPrimitive } from "@prism3d/cad/polygon";
import { encodeMesh } from "../geometry.ts";

const digest = (data: Uint8Array | string) => new Bun.CryptoHasher("sha256").update(data).digest("hex");
const box = createPrimitive({ kind: "box", sizeMm: [0.25, 2, 8] });
const selected = Array.from({ length: 10 }, (_, i) => i);
const surface = (bytes: Uint8Array) => ({ bytes, sha256: digest(bytes), errorMm: 0 });

function fin(width: number, scale = 1, offset = 0) {
  const points = box.points.map(([x, y, z]): Point =>
    [(x > 0 ? width - 0.125 : x) * scale + offset, y * scale, (z + (y > 0 ? 1 : 0)) * scale]);
  return surface(encodeMesh(points, box.indices));
}

function plan(a: PackedSurface, b: PackedSurface): CorrectionPlan {
  return {
    version: 1, bodyId: "fin", placementSha256: digest("design:1"),
    before: { revision: "a", sha256: a.sha256 }, after: { revision: "b", sha256: b.sha256 },
    faces: selected, maxMoveMm: 0.5, process: { nozzleMm: 0.4 },
  };
}

const before = fin(0.25), after = fin(0.75);
async function compare(a = before, b = after, request = plan(a, b)) {
  const result = await compareCorrection(a, b, request);
  if (!result.ok) throw Error(result.reason);
  expect(result.planSha256).toBe(digest(JSON.stringify(request)));
  expect(result.plan).toEqual(request);
  return result;
}

test("recompute the opposite witness of an unchanged face and retain remaining warnings", async () => {
  const result = await compare();
  expect(result.moved).toEqual([1, 2, 5, 6].map(vertex => ({ vertex, distanceMm: 0.5 })));
  expect(result.unchanged).toBe(false);
  expect(selected).not.toContain(10);
  expect(result.before.samples[10]).toMatchObject({ face: 10, thickness: { face: 6, mm: 0.25 } });
  expect(result.after.samples[10]).toMatchObject({ face: 10, thickness: { face: 6, mm: 0.75 } });
  expect(result.before.findings.filter(f => f.kind === "thin-wall")).toHaveLength(4);
  expect(result.after.findings.every(f => f.kind === "fragile" && f.basis === "estimate")).toBe(true);
  expect(result.after.findings).toHaveLength(4);
  expect(result.after.findings).toEqual(printability("b", decodeMesh(after.bytes, 0), { nozzleMm: 0.4 }).findings);
  expect(result.after.volumeMm3).toBe(12);
  expect(result.before.volumeMm3).toBe(4);
  expect(await compare()).toEqual(result);
});

test("bind complete process, placed geometry and scale without inferring a profile or improvement", async () => {
  const request = plan(before, after);
  const bare = await compare(before, after, { ...request, process: {} });
  expect(bare.before.findings).toEqual([]);
  expect(bare.after.unavailable).toHaveLength(5);
  expect(bare.after.samples[10]!.thickness?.mm).toBe(0.75);
  const widerNozzle = await compare(before, after, { ...request, process: { nozzleMm: 0.8 } });
  expect(widerNozzle.after.findings.some(f => f.kind === "thin-wall")).toBe(true);
  const base = await compare(before, before);
  expect(base.unchanged).toBe(true);
  expect(base.after.findings).toEqual(base.before.findings);
  const pose = await compare(before, after, { ...request, placementSha256: digest("another placement") });
  const shifted = await compare(fin(0.25, 1, 5), fin(0.75, 1, 5));
  const smaller = await compare(fin(0.25, 0.5), fin(0.75, 0.5));
  const all = [bare, widerNozzle, base, pose, shifted, smaller, await compare()];
  expect(new Set(all.map(r => r.planSha256)).size).toBe(all.length);
  expect(await compareCorrection(fin(0.25, 0.5), after, request)).toEqual({ ok: false, reason: "source-mismatch" });
});

test("reject an index permutation, an unselected incident face and exterior signed zero", async () => {
  const request = plan(before, after);
  const changed = before.bytes.slice();
  const start = 8 + box.points.length * 12;
  changed.set(changed.slice(start + 12, start + 24), start);
  const bad = surface(changed);
  expect(await compareCorrection(before, bad, plan(before, bad))).toEqual({ ok: false, reason: "topology" });
  expect(await compareCorrection(before, after, { ...request, faces: selected.slice(1) }))
    .toEqual({ ok: false, reason: "outside-region" });
  const flip = (id: number) => {
    const bytes = before.bytes.slice();
    new DataView(bytes.buffer).setFloat32(8 + id * 12 + 8, -0, true);
    return surface(bytes);
  };
  const remote = flip(0);
  expect(await compareCorrection(before, remote, plan(before, remote))).toEqual({ ok: false, reason: "outside-region" });
  const local = flip(1);
  expect(local.sha256).not.toBe(before.sha256);
  expect((await compare(before, local)).unchanged).toBe(true);
});

test("reject invalid geometry, incomplete bindings and exact displacement overrun; no partial reports", async () => {
  const request = plan(before, after);
  for (const patch of [
    { maxMoveMm: -1 }, { faces: [] }, { faces: [1, 1] }, { faces: [10, 9] }, { faces: [12] },
    { process: { nozzleMm: 0 } }, { process: { unknown: 1 } }, { process: null },
    { placementSha256: "unknown" }, { before: request.after }, { version: 2 },
  ]) {
    const result = await compareCorrection(before, after, { ...request, ...patch } as CorrectionPlan);
    expect(result).toEqual({ ok: false, reason: "invalid-plan" });
  }
  expect(await compareCorrection(before, after, { ...request, maxMoveMm: 0.5 - Number.EPSILON }))
    .toEqual({ ok: false, reason: "motion" });
  for (const b of [fin(0), fin(-0.125)]) {
    expect(await compareCorrection(before, b, plan(before, b))).toEqual({ ok: false, reason: "invalid-mesh" });
  }
  const oversized = surface(encodeMesh(box.points, Array(3 * 1025).fill(0)));
  expect(await compareCorrection(before, oversized, plan(before, oversized))).toEqual({ ok: false, reason: "limit" });
  const crowded = surface(encodeMesh(box.points, Array(3 * 1024).fill(0)));
  expect(await compareCorrection(crowded, crowded, plan(crowded, crowded))).toEqual({ ok: false, reason: "limit" });
  expect(await compareCorrection({ ...before, errorMm: 0.001 }, after, request)).toEqual({ ok: false, reason: "invalid-mesh" });
});

test("capture plan before hashing and refuse either changing, replaced or detached payload", async () => {
  const faces = [...selected], process = { nozzleMm: 0.4 };
  const pending = compareCorrection(before, after, { ...plan(before, after), faces, process });
  faces.pop();
  process.nozzleMm = 1;
  expect(await pending).toEqual(await compare());
  for (const change of ["mutation", "replace", "detach", "digest"]) {
    const a = fin(0.25), b = fin(0.75);
    const comparison = compareCorrection(a, b, plan(a, b));
    if (change === "mutation") a.bytes.fill(0);
    if (change === "replace") b.bytes = b.bytes.slice();
    if (change === "detach") structuredClone(a.bytes, { transfer: [a.bytes.buffer] });
    if (change === "digest") b.sha256 = a.sha256;
    expect(await comparison).toEqual({ ok: false, reason: "source-mismatch" });
  }
  expect(digest(before.bytes)).toBe(before.sha256);
  expect(digest(after.bytes)).toBe(after.sha256);
});
