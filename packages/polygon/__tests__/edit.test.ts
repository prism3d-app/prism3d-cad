import { expect, test } from "bun:test";
import { inspectMesh, type Mesh } from "@prism3d/cad/analysis";
import { createPrimitive, editRegion, selectRegion, type Edit, type Pick } from "@prism3d/cad/polygon";

const box = createPrimitive({ kind: "box", sizeMm: [20, 16, 4] });
const top = selectRegion(box, { kind: "faces", ids: [3, 2] });
const raise: Edit = { kind: "transform", matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 2] };
const inset: Edit = { kind: "inset", distanceMm: 3 };
const extrude: Edit = { kind: "extrude", offsetMm: [0, 0, 8] };

test("primitive scale, outward winding and growth over indexed edges only", () => {
  expect(inspectMesh(box).volumeMm3).toBe(20 * 16 * 4);
  const diamond = createPrimitive({ kind: "octahedron", sizeMm: [6, 8, 10] });
  expect(inspectMesh(diamond).volumeMm3).toBe(6 * 8 * 10 / 6);
  expect(selectRegion(box, { kind: "faces", ids: [2], grow: "ring" }).faces).toEqual([2, 3, 5, 7]);
  expect(selectRegion(diamond, { kind: "faces", ids: [1], grow: "connected" }).faces)
    .toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  expect(top.vertices).toEqual([4, 5, 6, 7]);
  expect(Object.isFrozen(top.faces)).toBe(true);
  expect(() => createPrimitive({ kind: "box", sizeMm: [0, 2, 3] })).toThrow(RangeError);
  expect(() => createPrimitive({ kind: "sphere", sizeMm: [1, 2, 3] } as never)).toThrow(RangeError);
});

test("a remote tip edit leaves the seating plane and original source unchanged", () => {
  const pedestal = editRegion(box, top, inset, 20);
  expect(inspectMesh(pedestal.mesh).volumeMm3).toBe(1280);
  expect(pedestal.remap.faces.slice(0, 4)).toEqual([0, 1, null, null]);
  expect(pedestal.remap.edges).toContainEqual({ from: [4, 6], to: null });
  expect(pedestal.remap.edges).toContainEqual({ from: [4, 5], to: [4, 5] });
  expect(pedestal.affected.before).toEqual([2, 3]);
  expect(pedestal.affected.after).toEqual([2, 3, 12, 13, 14, 15, 16, 17, 18, 19]);
  const cap = selectRegion(pedestal.mesh, { kind: "faces", ids: pedestal.capFaces });
  const body = editRegion(pedestal.mesh, cap, extrude, 28).mesh;
  expect(inspectMesh(body).volumeMm3).toBe(1280 + 14 * 10 * 8);
  const tip = selectRegion(body, { kind: "vertices", ids: [12] });
  const edit = editRegion(body, tip, raise, 28);
  expect(edit.mesh.points[12]).toEqual([-7, -5, 14]);
  expect(edit.mesh.points.slice(0, 8)).toEqual([...box.points]);
  expect(edit.mesh.points[0]).not.toBe(box.points[0]);
  expect(edit.mesh.indices.slice(0, 6)).toEqual(box.indices.slice(0, 6));
  expect(edit.affected.before).not.toContain(0);
  expect(edit.affected.after).toEqual(edit.affected.before);
  expect(edit.remap.vertices[12]).toBe(12);
  expect(edit.remap.faces[2]).toBe(2);
  expect(Object.isFrozen(edit.mesh.points[12])).toBe(true);
  expect(body.points[12]![2]).toBe(12);
  expect(box.points).toHaveLength(8);
});

test("weld needs one short edge and invalidates ambiguous references across compaction", () => {
  const diamond = createPrimitive({ kind: "octahedron", sizeMm: [6, 8, 10] });
  const edge = selectRegion(diamond, { kind: "edges", ids: [[3, 2]] });
  const weld = { kind: "weld", keep: 3, toleranceMm: 5 } as const;
  expect(() => editRegion(diamond, edge, { ...weld, toleranceMm: 4.999 }, 8)).toThrow(RangeError);
  expect(() => editRegion(diamond, edge, { ...weld, keep: 0 }, 8)).toThrow(RangeError);
  const merged = editRegion(diamond, edge, weld, 8);
  expect(inspectMesh(merged.mesh).defects).toEqual([]);
  expect(merged.mesh.points).toHaveLength(5);
  expect(merged.remap.vertices).toEqual([0, 1, null, null, 3, 4]);
  expect(merged.remap.edges).toContainEqual({ from: [4, 5], to: [3, 4] });
  expect(merged.remap.edges).toContainEqual({ from: [2, 3], to: null });
  expect(merged.remap.faces).toEqual([null, 0, 1, null, null, 3, 4, null]);
});

test("fill only an explicit single convex open loop and preserve the original faces", () => {
  const open = { ...box, indices: [...box.indices.slice(0, 6), ...box.indices.slice(12)] };
  const rim = selectRegion(open, { kind: "edges", ids: [[6, 5], [7, 4], [5, 4], [7, 6]] });
  expect(rim.edges).toEqual([[4, 5], [4, 7], [5, 6], [6, 7]]);
  const gap = selectRegion(open, { kind: "edges", ids: rim.edges.slice(1) });
  expect(() => editRegion(open, gap, { kind: "fill" }, 12)).toThrow(/loop/);
  expect(() => editRegion(open, rim, { kind: "fill" }, 11)).toThrow(/budget/);
  expect(() => editRegion(open, rim, { kind: "weld", keep: 6, toleranceMm: 20 }, 12)).toThrow();
  const filled = editRegion(open, rim, { kind: "fill" }, 12);
  expect(filled.mesh.indices.slice(0, 30)).toEqual(open.indices);
  expect(filled.affected.after).toEqual([10, 11]);
  expect(inspectMesh(filled.mesh).volumeMm3).toBe(1280);
  const interior = selectRegion(box, { kind: "edges", ids: rim.edges });
  expect(() => editRegion(box, interior, { kind: "fill" }, 12)).toThrow(/open edge/);
});

test("stale or foreign regions cannot retarget matching IDs", () => {
  const copy = { ...box, points: box.points.map(p => [...p] as [number, number, number]), indices: [...box.indices] };
  expect(() => editRegion(copy, top, raise, 12)).toThrow(/Stale/);
  const region = selectRegion(copy, { kind: "vertices", ids: [4] });
  copy.indices.reverse();
  expect(() => editRegion(copy, region, raise, 12)).toThrow(/Stale/);
  copy.indices.reverse();
  copy.points[4]![0] = 9;
  expect(() => editRegion(copy, region, raise, 12)).toThrow(/Stale/);
  copy.points[4]![0] = -10;
  expect(editRegion(copy, region, raise, 12).mesh.points[4]).toEqual([-10, -8, 6]);
  expect<Mesh>(copy).toEqual(box);
});

test("refuse unsupported patches and ambiguous boundary changes", () => {
  const open: Mesh = {
    ...box, points: [[0, 0, 0], [4, 0, 0], [3, 4, 0], [0, 4, 0]], indices: [0, 1, 2, 0, 2, 3],
  };
  const patch = (mesh: Mesh) => selectRegion(mesh, { kind: "faces", ids: [0], grow: "connected" });
  expect(() => editRegion(open, patch(open), { kind: "inset", distanceMm: 1 }, 10)).toThrow(/rectangle/);
  const across = selectRegion(open, { kind: "edges", ids: [[0, 2]] });
  expect(() => editRegion(open, across, { kind: "weld", keep: 0, toleranceMm: 5 }, 10)).toThrow(/boundary/);
  const concave: Mesh = { ...open, points: [[0, 0, 0], [4, 0, 0], [1, 1, 0], [0, 4, 0]] };
  expect(() => editRegion(concave, patch(concave), extrude, 10)).toThrow(/convex/);
  const star: Mesh = { ...open, points: [...open.points, [2, 2, 0]], indices: [0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4] };
  expect(() => editRegion(star, patch(star), extrude, 12)).toThrow(/interior/);
});

test("reject ambiguous input, invalid picks, degenerate outputs and excessive work; retry", () => {
  for (const bad of [
    { kind: "vertices", ids: [] }, { kind: "vertices", ids: [8] },
    { kind: "edges", ids: [[0, 6]] }, { kind: "edges", ids: [[0, 1], [1, 0]] },
    { kind: "faces", ids: [2, 2] }, { kind: "faces", ids: [2], grow: "all" },
    { kind: "edges", ids: [[0]] }, { kind: "bad", ids: [1] },
  ]) expect(() => selectRegion(box, bad as Pick)).toThrow(RangeError);
  for (const bad of [{ ...box, errorMm: 0.1 }, { ...box, indices: [...box.indices, 0, 2, 1] }]) {
    expect(() => selectRegion(bad, { kind: "faces", ids: [2] })).toThrow(RangeError);
  }
  for (const bad of [
    { kind: "extrude", offsetMm: [0, 0, -1] }, { kind: "inset", distanceMm: 8 },
    { kind: "transform", matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, -4] },
    { kind: "transform", matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0] },
    { kind: "transform", matrix: [NaN] }, { kind: "unknown" },
  ]) expect(() => editRegion(box, top, bad as Edit, 100)).toThrow(RangeError);
  for (const limit of [19, NaN, 1025, 20.5]) {
    expect(() => editRegion(box, top, extrude, limit)).toThrow(/budget/);
  }
  const tilted: Mesh = { ...box, points: [...box.points.slice(0, 7), [-10, 8, 5]] };
  const patch = selectRegion(tilted, { kind: "faces", ids: [2, 3] });
  expect(() => editRegion(tilted, patch, extrude, 20)).toThrow(/Nonplanar/);
  const edge = selectRegion(box, { kind: "edges", ids: [[4, 5]] });
  expect(editRegion(box, edge, raise, 12).mesh.points[5]).toEqual([10, -8, 6]);
  expect(inspectMesh(editRegion(box, top, extrude, 20).mesh).volumeMm3).toBe(3840);
});
