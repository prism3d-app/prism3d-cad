import { expect, test } from "bun:test";
import {
  clearance, decodeMesh, deviation, distanceToMesh, inspectMesh, sectionMesh,
  type Mesh, type Point,
} from "@prism3d/cad/analysis";

function mesh(points: Point[], indices = [0, 1, 2]): Mesh {
  return { space: "design", units: "mm", errorMm: 0, points, indices };
}

const tetra = mesh([[0, 0, 0], [2, 0, 0], [0, 3, 0], [0, 0, 4]], [
  0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3,
]);
const floor = mesh([[0, 0, 0], [4, 0, 0], [0, 4, 0]]);

function move(body: Mesh, dx: number, dy: number, dz: number): Mesh {
  return { ...body, points: body.points.map(([x, y, z]) => [x + dx, y + dy, z + dz]) };
}

function combine(a: Mesh, b: Mesh) {
  return mesh([...a.points, ...b.points], [...a.indices, ...b.indices.map(i => i + a.points.length)]);
}

test("volume in design mm³ survives translation and a thin wedge", () => {
  const placed = move(tetra, 999990, -999990, 500000);
  expect(inspectMesh(placed)).toMatchObject({ space: "design", units: "mm", volumeMm3: 2 * 3 * 4 / 6, defects: [] });
  const thin = mesh([...tetra.points.slice(0, 3), [0, 0, 1e-10]], [...tetra.indices]);
  const result = inspectMesh(thin);
  expect(Math.abs(result.volumeMm3! - 1e-10)).toBeLessThanOrEqual(result.volumeErrorMm3!);
});

test("diagnostics select the original open edges and faces, not a repaired shell", () => {
  const open = { ...tetra, indices: tetra.indices.slice(3) };
  const result = inspectMesh(open);
  expect(result.volumeMm3).toBeNull();
  expect(result.volumeErrorMm3).toBeNull();
  expect(result.defects).toHaveLength(3);
  expect(result.defects).toContainEqual({ kind: "open-edge", edge: [0, 1], faces: [0] });
  const flip = inspectMesh({ ...tetra, indices: [0, 1, 2, ...open.indices] });
  expect(flip.defects).toContainEqual({ kind: "winding", edge: [0, 1], faces: [0, 1] });
  expect(flip.volumeMm3).toBeNull();
  const insideOut = inspectMesh({ ...tetra, indices: [...tetra.indices].reverse() });
  expect(insideOut.defects[0]?.kind).toBe("inverted");
  expect(insideOut.volumeMm3).toBeNull();
  expect(inspectMesh(tetra).defects).toEqual([]);
});

test("edge components, a pinched vertex and a repeated triangle are distinct defects", () => {
  const detached = combine(tetra, move(tetra, 3, 0, 0));
  const report = inspectMesh(detached);
  expect(report.components.map(group => group.sort())).toEqual([[0, 1, 2, 3], [4, 5, 6, 7]]);
  expect(report.defects.map(d => d.kind)).toEqual(["disconnected", "disconnected"]);
  expect(report.volumeMm3).toBeNull();
  const pinch = mesh([...tetra.points, [-2, 0, 0], [0, -3, 0], [0, 0, -4]],
    [...tetra.indices, ...tetra.indices.map(i => i ? i + 3 : 0)]);
  const vertex = inspectMesh(pinch).defects.find(d => d.kind === "non-manifold-vertex");
  expect(vertex).toMatchObject({ vertex: 0, faces: [0, 1, 2, 4, 5, 6] });
  const duplicate = inspectMesh({ ...tetra, indices: [...tetra.indices, 0, 2, 1] });
  expect(duplicate.defects).toContainEqual({ kind: "non-manifold-edge", edge: [0, 2], faces: [0, 2, 4] });
  expect(duplicate.defects).toContainEqual({ kind: "self-intersection", faces: [0, 4] });
});

test("a path away from a pinched vertex connects the mesh but not its two fans", () => {
  const strip = mesh([[0, 0, 1], [0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0]],
    [0, 1, 2, 2, 1, 3, 2, 3, 4, 4, 3, 0]);
  const report = inspectMesh(strip);
  expect(report.components).toEqual([[0, 1, 2, 3]]);
  expect(report.defects).toEqual([
    { kind: "open-edge", edge: [0, 1], faces: [0] },
    { kind: "open-edge", edge: [2, 0], faces: [0] },
    { kind: "open-edge", edge: [1, 3], faces: [1] },
    { kind: "open-edge", edge: [4, 2], faces: [2] },
    { kind: "open-edge", edge: [3, 0], faces: [3] },
    { kind: "open-edge", edge: [0, 4], faces: [3] },
    { kind: "non-manifold-vertex", vertex: 0, faces: [0, 3] },
  ]);
});

test("find interior piercings, unindexed contacts and coplanar crossings, including adjacent folds", () => {
  for (const other of [
    mesh([[1, 1, -1], [1, 1, 1], [2, 1, 1]]),
    mesh([[1, 1, 0], [1, 1, 1], [2, 1, 1]]),
    mesh([[-1, 1, 0], [4, 1, 0], [2, -1, 0]]),
  ]) {
    const result = inspectMesh(combine(floor, other));
    expect(result.defects).toContainEqual({ kind: "self-intersection", faces: [0, 1] });
    expect(clearance(floor, other).distanceMm).toBe(0);
    expect(clearance(other, floor).distanceMm).toBe(0);
  }
  const fold = mesh([...floor.points, [3, 4, 0]], [0, 1, 2, 1, 0, 3]);
  expect(inspectMesh(fold).defects).toContainEqual({ kind: "self-intersection", faces: [0, 1] });
  expect(inspectMesh(combine(floor, move(floor, 0, 0, 1e-10))).defects.some(d => d.kind === "self-intersection")).toBe(false);
});

test("a folded octahedron has paired edges and positive algebraic volume but no solid volume", () => {
  const octahedron = mesh([[0, 0, 2], [0, 0, -2], [1, 0, 0], [0, 1, 0], [-1, 0, 0], [0, -1, 0]], [
    0, 2, 3, 0, 3, 4, 0, 4, 5, 0, 5, 2, 1, 3, 2, 1, 4, 3, 1, 5, 4, 1, 2, 5,
  ]);
  expect(inspectMesh(octahedron).volumeMm3).toBeCloseTo(8 / 3, 12);
  const folded = inspectMesh({ ...octahedron, points: [[1.5, 0, -1], ...octahedron.points.slice(1)] });
  expect(folded.volumeMm3).toBeNull();
  expect(folded.defects.length).toBeGreaterThan(0);
  expect(folded.defects.every(d => d.kind === "self-intersection")).toBe(true);
});

test("nearest point may be inside a facet, on an edge, or at an endpoint", () => {
  const pair = combine(floor, move(floor, 0, 0, 5));
  expect(distanceToMesh([1, 1, 4], pair)).toMatchObject({ face: 1, distanceMm: 1 });
  expect(distanceToMesh([3, 3, 0], floor).distanceMm).toBeCloseTo(Math.SQRT2, 12);
  expect(distanceToMesh([-3, -4, 0], floor).distanceMm).toBe(5);
  expect(distanceToMesh([1, 1, 1e-10], floor).errorMm).toBeGreaterThan(1e-10);
});

test("closest edge interiors and the selected limiting face survive operand reversal", () => {
  const across = mesh([[2, -2, 0.25], [2, 2, 0.25], [2, 0, 3]]);
  const near = mesh([[0, 0, 0], [4, 0, 0], [2, 0, -1]]);
  const pair = { ...combine(move(near, 0, 0, -5), near), errorMm: 0.01 };
  const result = clearance(pair, { ...across, errorMm: 0.02 });
  expect(result).toMatchObject({ faceA: 1, faceB: 0, distanceMm: 0.25 });
  expect(result.errorMm).toBeGreaterThanOrEqual(0.03);
  expect(clearance(across, pair)).toMatchObject({ faceA: 0, faceB: 1, distanceMm: 0.25 });
  expect(clearance(floor, move(floor, 0, 0, 0.002)).distanceMm).toBeCloseTo(0.002, 12);
});

test("deviation bounds a known offset, reports missing surfaces in reverse and flags an unsampled gap", () => {
  const shifted = { ...move(floor, 0, 0, -0.5), errorMm: 0.01 };
  const result = deviation(shifted, { ...floor, errorMm: 0.02 });
  expect(result.samples[2]).toEqual({ vertex: 2, face: 0, distanceMm: 0.5 });
  expect(result.regions[0]!.lowerMm).toBeCloseTo(0.47, 6);
  expect(result.upperMm).toBeCloseTo(0.53, 6);
  const both = combine(floor, move(floor, 0, 0, 8));
  expect(deviation(floor, both).upperMm).toBeLessThan(1e-7);
  expect(deviation(both, floor).lowerMm).toBeCloseTo(8, 6);
  expect(deviation(tetra, tetra).upperMm).toBeLessThan(1e-7);
  const bridge = mesh([[0, 0, 0], [0, 4, 0], [0, 0, 8]]);
  const gap = deviation(bridge, both);
  expect(gap.samples.every(s => s.distanceMm === 0)).toBe(true);
  expect(gap.lowerMm).toBe(0);
  expect(gap.upperMm).toBeGreaterThanOrEqual(4);
});

test("plane sections locate transverse segments but never promise a loop or a source cut", () => {
  const plane = { origin: [0, 0, 2], normal: [0, 0, -5] } as const;
  const result = sectionMesh(tetra, plane);
  expect(result.complete).toBe(true);
  expect(result.segments).toHaveLength(3);
  expect(result.segments).toContainEqual({ face: 1, start: [1, 0, 2], end: [0, 0, 2] });
  expect(result.sourceErrorMm).toBe(result.errorMm);
  const open = sectionMesh({ ...floor, errorMm: 0.001 }, { origin: [1, 0, 0], normal: [1, 1, 0] });
  expect(open.segments).toEqual([{ face: 0, start: [1, 0, 0], end: [0, 1, 0] }]);
  expect(open.sourceErrorMm).toBeNull();
  expect(sectionMesh(floor, plane)).toMatchObject({ segments: [], complete: true });
  const coplanar = sectionMesh(tetra, { ...plane, origin: [0, 0, 0] });
  expect(coplanar).toMatchObject({ complete: false, ambiguousFaces: [0, 1, 2, 3], segments: [] });
  const sliver = mesh([[1, 1, 0], [2, 1, 1], [1, 2, 1]]);
  const collapsed = sectionMesh(sliver, { ...plane, origin: [0, 0, 1e-20] });
  expect(collapsed).toMatchObject({ complete: false, ambiguousFaces: [0], segments: [] });
  expect(() => sectionMesh(tetra, { ...plane, normal: [0, 0, 0] })).toThrow(RangeError);
});

test("decode exactly the placed view, refuse malformed input and retry without changing bytes", () => {
  const padded = new Uint8Array(58);
  const bytes = padded.subarray(1, -1);
  const view = new DataView(bytes.buffer, 1);
  view.setUint32(0, 3, true);
  view.setUint32(4, 1, true);
  floor.points.flat().forEach((x, i) => view.setFloat32(8 + 4 * i, x, true));
  floor.indices.forEach((x, i) => view.setUint32(44 + 4 * i, x, true));
  const original = bytes.slice();
  expect(() => decodeMesh(bytes.subarray(1), 0)).toThrow(RangeError);
  expect(decodeMesh(bytes, 0)).toEqual(floor);
  expect(bytes).toEqual(original);
});

test("refuse wrong frame, uncertain scale, invalid coordinates, topology data and excess work", () => {
  for (const patch of [
    { space: "local" }, { units: "cm" }, { transform: [] }, { errorMm: -1 }, { errorMm: NaN },
    { points: [[0, 1], ...floor.points.slice(1)] }, { points: [[0, Infinity, 0], ...floor.points.slice(1)] },
    { indices: [] }, { indices: [0, 1] }, { indices: [0, 1, 3] }, { indices: [0, 0, 1] },
    { indices: Array(1025).fill([0, 1, 2]).flat() }, { ...tetra, indices: [0, 1, 2, 1, 2, 0] },
  ]) {
    expect(() => inspectMesh({ ...floor, ...patch } as Mesh)).toThrow(RangeError);
  }
  expect(() => distanceToMesh([0, 0, Number.MIN_VALUE], floor)).toThrow(RangeError);
  expect(() => clearance(floor, { ...floor, errorMm: Infinity })).toThrow(RangeError);
  expect(() => deviation({ ...floor, indices: [2, 1, -1] }, floor)).toThrow(RangeError);
  expect(distanceToMesh([1, 1, 1], floor).distanceMm).toBe(1);
});
