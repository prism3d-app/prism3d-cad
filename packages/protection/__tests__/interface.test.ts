import { expect, test } from "bun:test";
import { decodeMesh, inspectMesh, type Mesh, type Point } from "@prism3d/cad/analysis";
import { createPrimitive, editRegion, refineRegion, selectRegion } from "@prism3d/cad/polygon";
import { checkInterface, type InterfacePlan } from "@prism3d/cad/protection";
import { sculpt, type Stroke } from "@prism3d/cad/sculpt";
import { encode, opening, stock } from "../../manufacturing/__tests__/fixture.ts";

const box = createPrimitive({ kind: "box", sizeMm: [6, 6, 6] });
function translate(mesh: Mesh, [dx, dy, dz]: Point): Mesh {
  return { ...mesh, points: mesh.points.map(([x, y, z]) => [x + dx, y + dy, z + dz]) };
}
const gauge = createPrimitive({ kind: "box", sizeMm: [2, 2, 2] });
const seat = {
  anchor: { kind: "seat", name: "figure/seat", origin: [0, 0, 0], inward: [0, 0, 1] },
  gauge: translate(gauge, [0, 0, -2.5]), minClearanceMm: 0.49, maxDeviationMm: 0,
} as const satisfies InterfacePlan;
const all = (mesh: Mesh) => selectRegion(mesh, { kind: "faces", ids: [0], grow: "connected" });
const stroke: Stroke = {
  brush: { kind: "grab", deltaMm: [0.75, 0, 0] }, strength: 1, falloff: "linear",
  centresMm: [[3, 3, 0], [3, 3, 6]], radiusMm: 1, symmetry: "none", detail: null,
};
const budget = { maxFaces: 64, maxMoveMm: 1 };

test("refuse a crossing stroke, then independently check both a masked retry and a remote edit", () => {
  const saved = structuredClone({ seat, box });
  const region = all(box);
  const unmasked = box.points.map(() => 0);
  const crossing = sculpt(box, region, unmasked, stroke, budget);
  expect(checkInterface(seat, box, crossing.mesh)).toEqual({ ok: false, reason: "deviation" });
  const original = checkInterface(seat, box, box);
  if (!original.ok) throw new Error(original.reason);
  expect(original.reference.mask).toEqual([1, 1, 1, 1, 0, 0, 0, 0]);
  const retry = sculpt(box, region, original.reference.mask, stroke, budget);
  expect(retry.moved).toEqual([6]);
  const accepted = checkInterface(seat, box, retry.mesh);
  expect(accepted).toMatchObject({
    ok: true, name: "figure/seat", deviation: { lowerMm: 0, upperMm: 0 },
    candidate: { clearance: { distanceMm: 0.5 }, opening: null },
  });
  const remote = sculpt(box, region, unmasked, { ...stroke, centresMm: [[3, 3, 6]] }, budget);
  expect(checkInterface(seat, box, remote.mesh)).toEqual(accepted);
  expect({ seat, box }).toEqual(saved);
});

test("masked remesh can still lose clearance outside the protected seat", () => {
  const plan = { ...seat, gauge: translate(createPrimitive({ kind: "box", sizeMm: [2, 2, 5] }), [4.5, 1, -1]) };
  const initial = checkInterface(plan, box, box);
  if (!initial.ok) throw new Error(initial.reason);
  const region = selectRegion(box, { kind: "faces", ids: [6] });
  const changed = sculpt(box, region, initial.reference.mask, {
    ...stroke, centresMm: [[3, 1, 2]], detail: { splitAboveMm2: 12, maxDeviationMm: 0 },
  }, budget);
  expect(changed.moved).toEqual([8]);
  expect(changed.mesh.points.slice(0, 8)).toEqual([...box.points]);
  expect(changed.mask.slice(0, 8)).toEqual(initial.reference.mask);
  expect(checkInterface(plan, box, changed.mesh)).toEqual({ ok: false, reason: "clearance" });
  const measured = checkInterface({ ...plan, minClearanceMm: 0.24 }, box, changed.mesh);
  expect(measured).toMatchObject({ ok: true, candidate: { clearance: { distanceMm: 0.25 } } });
});

test("resolve a reindexed or remeshed seat and measure permitted edge movement", () => {
  const faces = selectRegion(box, { kind: "faces", ids: [0, 1] });
  const split = refineRegion(box, faces, { kind: "subdivide" }, { maxFaces: 16, maxDeviationMm: 0 });
  const reordered = { ...split.mesh, indices: [...split.mesh.indices.slice(6), ...split.mesh.indices.slice(0, 6)] };
  const report = checkInterface(seat, box, reordered);
  if (!report.ok) throw new Error(report.reason);
  expect(report.candidate.mask).toEqual([1, 1, 1, 1, 0, 0, 0, 0, 1, 1]);
  expect(report.candidate.faces).toEqual([10, 11, 12, 13, 14, 15]);
  expect(report.deviation.upperMm).toBe(0);
  const shifted = translate(box, [0.01, 0, 0]);
  const loose = checkInterface({ ...seat, maxDeviationMm: 0.011 }, box, shifted);
  if (!loose.ok) throw new Error(loose.reason);
  expect(loose.deviation.lowerMm).toBeCloseTo(0.01, 6);
  expect(loose.deviation.upperMm).toBeCloseTo(0.01, 6);
  expect(checkInterface(seat, box, shifted)).toEqual({ ok: false, reason: "deviation" });
});

test("check an anchored blind opening separately from the gauge gap, including after reload", async () => {
  const pin = translate(createPrimitive({ kind: "box", sizeMm: [2, 2, 3] }), [0, 0, -1.5]);
  const plan = { ...seat, anchor: { kind: "pocket", ...opening(1) }, gauge: pin } as const;
  const stockMesh = async (radius: number) => decodeMesh(new Uint8Array(await encode(stock(1, radius)).arrayBuffer()), 0);
  const body = await stockMesh(3.1);
  const tip = selectRegion(body, { kind: "vertices", ids: [0] });
  const remote = editRegion(body, tip, {
    kind: "transform", matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1],
  }, 256);
  const restored = structuredClone({ plan, body });
  const report = checkInterface(restored.plan, restored.body, remote.mesh);
  if (!report.ok) throw new Error(report.reason);
  expect(report.candidate.opening?.measuredDiameterMm).toBeCloseTo(6.2 * Math.cos(Math.PI / 32), 5);
  expect(report.candidate.opening?.mouth).not.toBe(restored.plan.anchor.mouth);
  expect(report.candidate.clearance.distanceMm).toBe(0.5);
  expect(report.candidate.mask.slice(0, 6)).toEqual([0, 1, 1, 0, 1, 1]);
  expect(report.deviation.upperMm).toBe(0);
  expect(checkInterface(plan, body, await stockMesh(2.8))).toEqual({ ok: false, reason: "opening" });
  expect(checkInterface(plan, body, translate(body, [0.25, 0, 0]))).toEqual({ ok: false, reason: "opening" });
});

// Connected stock with two identical blind recesses, facing down. Construct
// the skin from the exposed faces of a two-layer rectangular cell grid.
function lookalikes(): Mesh {
  const points: Point[] = [], indices: number[] = [];
  const ids = new Map<string, number>();
  const cell = createPrimitive({ kind: "box", sizeMm: [2, 2, 1] });
  const tiles = new Map<string, number[]>();
  function addCell(offset: Point) {
    const vertices = translate(cell, offset).points.map(p => {
      if (!ids.has(String(p))) ids.set(String(p), points.push(p) - 1);
      return ids.get(String(p))!;
    });
    for (let i = 0; i < cell.indices.length; i += 6) {
      const quad = cell.indices.slice(i, i + 6).map(j => vertices[j]!);
      const key = [...new Set(quad)].sort().join();
      if (!tiles.delete(key)) tiles.set(key, quad);
    }
  }
  for (const x of [-4, -2, 0, 2, 4]) {
    for (const y of [-2, 0, 2]) {
      addCell([x, y, 1]);
      if (Math.abs(x) !== 2 || y !== 0) addCell([x, y, 0]);
    }
  }
  const used = [...new Set([...tiles.values()].flat())];
  for (const quad of tiles.values()) indices.push(...quad.map(i => used.indexOf(i)));
  return { ...cell, points: used.map(i => points[i]!), indices };
}

test("two lookalike recesses never rebind a protected name by diameter", () => {
  const twice = lookalikes();
  expect(inspectMesh(twice).volumeMm3).toBe(10 * 6 * 2 - 2 * 2 * 2);
  const plan: InterfacePlan = {
    ...seat, anchor: {
      kind: "pocket", ...opening(1), mouth: [-2, 0, 0], depthMm: 1, diameterMm: 2.4, toleranceMm: 0.5,
    },
  };
  expect(checkInterface(plan, twice, twice)).toEqual({ ok: false, reason: "anchor" });
});

test("refuse unsupported plans, missing anchors, invalid geometry and ambiguous containment", () => {
  for (const patch of [
    { maxDeviationMm: NaN }, { minClearanceMm: -1 }, { gauge: { ...gauge, errorMm: 1 } },
    { anchor: { ...seat.anchor, inward: [1, 1, 0] } }, { anchor: { ...seat.anchor, origin: [1, 0] } },
    { anchor: { kind: "pocket", ...opening(1), mouth: [0, 0, 1e6] } },
  ]) expect(checkInterface({ ...seat, ...patch } as InterfacePlan, box, box)).toEqual({ ok: false, reason: "plan" });
  for (const origin of [[3, 3, 0], [0, 4, 0], [0, 0, 0.1]] as const) {
    const plan = { ...seat, anchor: { ...seat.anchor, origin } };
    expect(checkInterface(plan, box, box)).toEqual({ ok: false, reason: "anchor" });
  }
  expect(checkInterface(seat, box, { ...box, errorMm: 0.01 })).toEqual({ ok: false, reason: "surface" });
  expect(checkInterface(seat, box, { ...box, indices: [0, 1] })).toEqual({ ok: false, reason: "surface" });
  const pointContact = createPrimitive({ kind: "octahedron", sizeMm: [6, 6, 6] });
  expect(checkInterface(seat, box, pointContact)).toEqual({ ok: false, reason: "anchor" });
  for (const bad of [translate(gauge, [0, 0, 1]), translate(gauge, [0, 0, -1])]) {
    expect(checkInterface({ ...seat, gauge: bad }, box, box)).toEqual({ ok: false, reason: "clearance" });
  }
  expect(checkInterface({ ...seat, minClearanceMm: 0.5 }, box, box)).toEqual({ ok: false, reason: "clearance" });
});
