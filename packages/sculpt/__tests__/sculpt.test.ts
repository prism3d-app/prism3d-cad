import { expect, test } from "bun:test";
import { inspectMesh, type Mesh } from "@prism3d/cad/analysis";
import { createPrimitive, selectRegion } from "@prism3d/cad/polygon";
import { sculpt, SculptError, type Brush, type Stroke } from "@prism3d/cad/sculpt";

const body = createPrimitive({ kind: "octahedron", sizeMm: [8, 8, 12] });
const all = (mesh: Mesh) => selectRegion(mesh, { kind: "faces", ids: [0], grow: "connected" });
const pick = all(body);
const unmasked = Object.freeze(body.points.map(() => 0));
const budget = { maxFaces: 32, maxMoveMm: 3 };
const draw: Stroke = {
  brush: { kind: "draw", heightMm: 2, direction: [0, 0, 5] },
  centresMm: [[4, 0, 6]], radiusMm: 3, strength: 1, falloff: "linear", symmetry: "none", detail: null,
};

function preview(brush: Brush, options: Partial<Stroke> = {}) {
  return sculpt(body, pick, unmasked, { ...draw, brush, ...options }, budget);
}

function refusal(perform: () => unknown, code: SculptError["code"]) {
  expect(perform).toThrow(expect.objectContaining({ code }));
}

test("draw, grab and normal displacement read one immutable snapshot", () => {
  expect(preview(draw.brush).mesh.points[2]).toEqual([4, 0, 8]);
  const grab = preview({ kind: "grab", deltaMm: [1, 2, 1] });
  expect(grab.mesh.points[2]).toEqual([5, 2, 7]);
  expect(grab.remap.vertices).toEqual([0, 1, 2, 3, 4, 5]);
  expect(grab.affected.before).toEqual([0, 3, 4, 7]);
  expect(grab.affected.after).toEqual(grab.affected.before);
  expect(preview({ kind: "inflate", distanceMm: 1 }).mesh.points[2]).toEqual([5, 0, 6]);
  expect(preview({ kind: "deflate", distanceMm: 1 }).mesh.points[2]).toEqual([3, 0, 6]);
  expect(body.points[2]).toEqual([4, 0, 6]);
});

test("nearest dab envelope, radius cutoff, smooth falloff, strength and fractional mask", () => {
  const mask = [0, 0, 0.5, 0, 1, 0];
  const stroke: Stroke = {
    ...draw, centresMm: [[3, 0, 6], [1, 0, 6], [3, 0, 6]], radiusMm: 4,
    strength: 0.5, falloff: "smooth", symmetry: "mirror-x",
  };
  const edit = sculpt(body, pick, mask, stroke, budget);
  expect(edit.mesh.points[2]![2]).toBe(6 + 2 * 0.5 * 0.5 * (0.75 ** 2 * 1.5));
  expect(edit.mesh.points[4]).toEqual(body.points[4]!);
  expect(edit.moved).toEqual([2]);
  expect(edit.mask).not.toBe(mask);
  expect(Object.isFrozen(edit.mask)).toBe(true);
  refusal(() => preview(draw.brush, { centresMm: [[1, 0, 6]] }), "empty");
});

test("mirror vectors once and cancel the normal component in a midplane tie", () => {
  const brush: Brush = { kind: "grab", deltaMm: [1, 0, 1] };
  const opposite = preview(brush, { symmetry: "mirror-x" });
  expect(opposite.mesh.points[2]).toEqual([5, 0, 7]);
  expect(opposite.mesh.points[4]).toEqual([-5, 0, 7]);
  const tied = preview(brush, { centresMm: [[1, 0, 12]], symmetry: "mirror-x", radiusMm: 2 });
  expect(tied.mesh.points[0]).toEqual([0, 0, 12.5]);
  expect(tied.moved).toEqual([0]);
});

test("uniform neighbour smoothing and flattening project the original vertex", () => {
  const smooth = preview({ kind: "smooth" }, { strength: 0.25 });
  expect(smooth.mesh.points[2]).toEqual([3, 0, 6]);
  const flat = preview({ kind: "flatten", normal: [2, 0, 0] }, { centresMm: [[3, 0, 6]], radiusMm: 2 });
  expect(flat.mesh.points[2]).toEqual([3.5, 0, 6]);
  refusal(() => preview({ kind: "smooth" }), "budget");
});

test("signed physical relief on a faceted miniature preserves the remote seat and retries after refusal", () => {
  const stamp: Brush = { kind: "stamp", depthMm: 0.5, minorRadiusMm: 1, normal: [1, 0, 0], tangent: [0, 0, 1] };
  refusal(() => preview({ ...stamp, depthMm: 0.501 }), "depth");
  refusal(() => preview({ ...stamp, normal: [-1, 0, 0] }), "surface");
  const raised = preview(stamp, { symmetry: "mirror-x" });
  expect(raised.mesh.points[2]).toEqual([4.5, 0, 6]);
  expect(raised.mesh.points[4]).toEqual([-4.5, 0, 6]);
  expect(raised.mesh.points[1]).toEqual(body.points[1]!);
  expect(inspectMesh(raised.mesh).volumeMm3).toBe(9 * 8 * 12 / 6);
  expect(preview({ ...stamp, depthMm: -0.5 }).mesh.points[2]).toEqual([3.5, 0, 6]);
  const offset = { centresMm: [[4, 0, 7]] } as const;
  expect(preview(stamp, { ...offset, radiusMm: 2 }).mesh.points[2]).toEqual([4.25, 0, 6]);
  refusal(() => preview({ ...stamp, tangent: [0, 1, 0] }, offset), "empty");
});

test("adaptive dabs retain old detail and transfer masks to new vertices for a subsequent stroke", () => {
  const wall = createPrimitive({ kind: "box", sizeMm: [6, 6, 0.1] });
  const top = selectRegion(wall, { kind: "faces", ids: [2, 3] });
  const mask = [0, 0, 0, 0, 1, 0, 1, 1];
  const request: Stroke = {
    ...draw, centresMm: [[1, -1, 0.1]], radiusMm: 8, symmetry: "mirror-x",
    detail: { splitAboveMm2: 10, maxDeviationMm: 0 },
  };
  refusal(() => sculpt(wall, top, mask, request, { ...budget, maxFaces: 15 }), "budget");
  const first = sculpt(wall, top, mask, request, budget);
  expect(first.mask).toEqual([...mask, 2 / 3, 1]);
  expect(first.moved).toEqual([8]);
  expect(first.remap.faces.slice(2, 4)).toEqual([null, null]);
  expect(first.refinementUpperMm).toBe(0);
  expect(first.mesh.points[8]![2]).toBeCloseTo(0.1 + 2 / 3, 12);
  expect(first.mesh.points[9]![2]).toBe(0.1);
  expect(first.mesh.points.slice(0, 8)).toEqual([...wall.points]);
  expect(first.regionFaces).toEqual([2, 3, 12, 13, 14, 15]);
  const next = selectRegion(first.mesh, { kind: "faces", ids: first.regionFaces });
  const second = sculpt(first.mesh, next, first.mask, { ...request, detail: null }, budget);
  expect(second.moved).toEqual([8]);
  expect(second.mesh.points[8]![2]).toBeGreaterThan(first.mesh.points[8]![2]);
  expect(second.mesh.points[9]).toEqual(first.mesh.points[9]!);
  expect(wall.points).toHaveLength(8);
});

test("refuse foreign and incomplete selections, invalid masks, invalid strokes and excessive cost", () => {
  const run = (patch: Partial<Stroke>) => preview(draw.brush, patch);
  const local = selectRegion(body, { kind: "faces", ids: [0] });
  refusal(() => sculpt(body, local, unmasked, draw, budget), "empty");
  refusal(() => sculpt({ ...body }, pick, unmasked, draw, budget), "selection");
  refusal(() => sculpt(body, selectRegion(body, { kind: "vertices", ids: [2] }), unmasked, draw, budget), "selection");
  for (const mask of [[], [0, NaN, 0, 0, 0, 0], [0, -1, 0, 0, 0, 0]]) {
    refusal(() => sculpt(body, pick, mask, draw, budget), "mask");
  }
  for (const maxMoveMm of [0, -1, NaN, 1.999]) {
    refusal(() => sculpt(body, pick, unmasked, draw, { ...budget, maxMoveMm }), "budget");
  }
  for (const bad of [
    { radiusMm: 0 }, { strength: 1.1 }, { centresMm: [] }, { centresMm: Array(65).fill([0, 0, 0]) },
    { centresMm: [[0, 0, Infinity]] }, { symmetry: "all" }, { falloff: "none" }, { detail: false },
    { brush: { kind: "unknown" } }, { brush: { kind: "flatten", normal: [0, 0, 0] } },
    { brush: { kind: "stamp", normal: [0, 0, 1], tangent: [0, 0, 1], minorRadiusMm: 1, depthMm: 0.1 } },
  ]) refusal(() => run(bad as Partial<Stroke>), "stroke");
  refusal(() => preview({ kind: "grab", deltaMm: [-4, 0, 0] }), "budget");
  refusal(() => sculpt(body, pick, unmasked, {
    ...draw, brush: { kind: "grab", deltaMm: [-8, 0, 0] },
  }, { ...budget, maxMoveMm: 8 }), "surface");
  expect(run({}).moved).toEqual([2]);
});
