import { expect, test } from "bun:test";
import { deviation, inspectMesh, type Mesh } from "@prism3d/cad/analysis";
import { createPrimitive, refineRegion, selectRegion } from "@prism3d/cad/polygon";

const exact = { maxFaces: 32, maxDeviationMm: 0 };
const sheet: Mesh = {
  space: "design", units: "mm", errorMm: 0,
  points: [[0, 0, 0], [6, 0, 0], [6, 6, 0], [0, 3, 0]], indices: [0, 1, 2, 0, 2, 3],
};
const all = (mesh: Mesh) => selectRegion(mesh, { kind: "faces", ids: [0], grow: "connected" });
const centres = (mesh: Mesh, ...ids: number[]) => selectRegion(mesh, { kind: "vertices", ids });
const subdivide = { kind: "subdivide" } as const;
const simplify = { kind: "simplify" } as const;
const adaptive = { kind: "adaptive", splitAboveMm2: 9 } as const;

test("adaptive split uses physical area, not length or index, and preserves the shared diagonal", () => {
  const region = all(sheet);
  const edit = refineRegion(sheet, region, adaptive, exact);
  expect(edit.before).toEqual({ faces: 2, minMm: [0, 0, 0], maxMm: [6, 6, 0] });
  expect(edit.after).toEqual({ ...edit.before, faces: 4 });
  expect(edit.affected).toEqual({ before: [0], after: [0, 2, 3] });
  expect(edit.mesh.points[4]).toEqual([4, 2, 0]);
  expect(edit.mesh.indices.slice(3, 6)).toEqual([0, 2, 3]);
  expect(edit.remap.faces).toEqual([null, 1]);
  expect(edit.remap.edges.every(e => e.from.join() === e.to?.join())).toBe(true);
  const boundary = (mesh: Mesh) => inspectMesh(mesh).defects.flatMap(d =>
    d.kind === "open-edge" ? [d.edge.join()] : []).sort();
  expect(boundary(edit.mesh)).toEqual(boundary(sheet));
  expect(edit.deviationUpperMm).toBe(0);
  const again = refineRegion(edit.mesh, all(edit.mesh), adaptive, exact);
  expect(again.affected).toEqual({ before: [], after: [] });
  expect(again.mesh).toEqual(edit.mesh);
});

test("subdivision and simplification round trip a thin closed wall, not the nearby face", () => {
  const wall = createPrimitive({ kind: "box", sizeMm: [6, 6, 0.01] });
  const patch = selectRegion(wall, { kind: "faces", ids: [2, 3] });
  const split = refineRegion(wall, patch, subdivide, exact);
  expect(split.after.faces).toBe(16);
  expect(split.affected.before).toEqual([2, 3]);
  expect(split.mesh.indices.slice(0, 6)).toEqual(wall.indices.slice(0, 6));
  expect(split.mesh.points.slice(0, 8)).toEqual([...wall.points]);
  expect(inspectMesh(split.mesh).volumeMm3).toBeCloseTo(0.36, 12);
  // Generic one-triangle coverage cannot prove the reverse distance here.
  expect(deviation(wall, split.mesh).upperMm).toBeGreaterThan(0.001);
  expect(split.deviationUpperMm).toBe(0);
  const restored = refineRegion(split.mesh, centres(split.mesh, 8, 9), simplify, exact);
  expect(restored.mesh).toEqual(wall);
  expect(restored.remap.vertices.slice(8)).toEqual([null, null]);
  expect(restored.remap.faces.slice(12)).toEqual([null, null, null, null]);
  expect(restored.remap.edges).toContainEqual({ from: [4, 8], to: null });
  expect(restored.affected.after).toEqual([2, 3]);
  expect(restored.deviationUpperMm).toBe(0);
});

test("rounded centroids do not inherit an exact coplanarity claim", () => {
  const slope: Mesh = { ...sheet, points: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], indices: [0, 1, 2] };
  const pick = all(slope);
  // Binary64 cannot put (1/3, 1/3, 1/3) exactly on x + y + z = 1.
  expect(() => refineRegion(slope, pick, subdivide, exact)).toThrow(/Deviation/);
  const edit = refineRegion(slope, pick, subdivide, { ...exact, maxDeviationMm: 1e-7 });
  expect(edit.deviationUpperMm).toBeGreaterThan(0);
  expect(edit.deviationUpperMm).toBeLessThan(1e-7);
});

test("fan displacement includes the lost peak even when all simplified vertex samples are zero", () => {
  const peak: Mesh = {
    ...sheet, points: [[0, 0, 0], [1, 1, 0.25], [4, 0, 0], [0, 4, 0], [-4, 0, 0]],
    indices: [0, 2, 1, 2, 3, 1, 3, 0, 1, 0, 3, 4],
  };
  const region = centres(peak, 1);
  const original = structuredClone(peak);
  expect(() => refineRegion(peak, region, simplify, { ...exact, maxDeviationMm: 0.25 })).toThrow(/budget/);
  expect(peak).toEqual(original);
  const edit = refineRegion(peak, region, simplify, { ...exact, maxDeviationMm: 0.251 });
  expect(edit.deviationUpperMm).toBeGreaterThanOrEqual(0.25);
  expect(edit.deviationUpperMm).toBeLessThan(0.251);
  expect(deviation(edit.mesh, peak).lowerMm).toBe(0);
  expect(deviation(peak, edit.mesh).lowerMm).toBeCloseTo(0.25, 6);
  expect(edit.remap.vertices).toEqual([0, null, 1, 2, 3]);
  expect(edit.remap.faces).toEqual([null, null, null, 1]);
  expect(edit.remap.edges).toContainEqual({ from: [3, 4], to: [2, 3] });
  expect(edit.after.maxMm[2]).toBe(0);
  expect(peak).toEqual(original);
});

test("refuse open, overlapping, low-valence and out-of-footprint centres without guessed repair", () => {
  const tetra: Mesh = {
    ...sheet, points: [[1, 1, 3], [0, 0, 0], [4, 0, 0], [0, 4, 0]],
    indices: [1, 2, 0, 2, 3, 0, 3, 1, 0, 3, 2, 1],
  };
  expect(() => refineRegion(tetra, centres(tetra, 0, 1), simplify, exact)).toThrow(/Overlapping/);
  expect(() => refineRegion(tetra, centres(tetra, 0), simplify, exact)).toThrow(/surface/);
  const slant: Mesh = { ...tetra, points: [[5, 1, 3], ...tetra.points.slice(1)] };
  expect(() => refineRegion(slant, centres(slant, 0), simplify, exact)).toThrow(/outside/);
  const open: Mesh = {
    ...sheet, points: [...sheet.points, [-1, 1, 0]], indices: [...sheet.indices, 0, 3, 4],
  };
  expect(() => refineRegion(open, centres(open, 0), simplify, exact)).toThrow(/Open fan/);
  expect(() => refineRegion(sheet, centres(sheet, 1), simplify, exact)).toThrow(/three/);
});

test("no partial refinement on invalid input, stale references or exceeded budget", () => {
  const region = all(sheet);
  for (const bad of [NaN, Infinity, -1, 0, Number.MIN_VALUE, 1e14]) {
    expect(() => refineRegion(sheet, region, { ...adaptive, splitAboveMm2: bad }, exact)).toThrow(/threshold/);
  }
  expect(() => refineRegion(sheet, region, { kind: "other" } as never, exact)).toThrow(/Unsupported/);
  expect(() => refineRegion(sheet, region, simplify, exact)).toThrow(/centres/);
  expect(() => refineRegion(sheet, centres(sheet, 1), subdivide, exact)).toThrow(/faces/);
  expect(() => refineRegion({ ...sheet }, region, adaptive, exact)).toThrow(/Stale/);
  expect(() => refineRegion(sheet, region, adaptive, { ...exact, maxDeviationMm: NaN })).toThrow(/budget/);
  expect(() => refineRegion(sheet, region, subdivide, { ...exact, maxFaces: 5 })).toThrow(/budget/);
  expect(refineRegion(sheet, region, subdivide, { ...exact, maxFaces: 6 }).after.faces).toBe(6);
  expect(sheet.indices).toEqual([0, 1, 2, 0, 2, 3]);
});
