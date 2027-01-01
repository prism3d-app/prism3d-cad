import { expect, test } from "bun:test";
import { inspectMesh, type Mesh, type Point } from "@prism3d/cad/analysis";
import { reconstructHandle, type HandlePlan, type Observation } from "@prism3d/cad/scan";

const plan: HandlePlan = {
  lengthMm: 40, calibrationMm: 10, rings: 5, sectors: 8, minimumRadiusMm: 2,
  toleranceMm: 0.15, maxFaces: 80, maxSamples: 100, fill: [], capEnds: true,
};
const anchors = [[0, 0, 0], [0, 0, 40], [10, 0, 0]] as const;

// Five measured profiles. A wider centre models a grip, not a cylinder.
const points: Point[] = [6, 8, 9, 8, 6].flatMap((r, i) =>
  Array.from({ length: 8 }, (_, j): Point => [r * Math.cos(j * Math.PI / 4), r * Math.sin(j * Math.PI / 4), 10 * i]));
function view(data: Mesh | readonly Point[] = points): Observation {
  return { id: "left", units: "mm", scale: 1, anchors, data };
}

function rotated(data: readonly Point[]): Observation {
  const local = ([x, y, z]: Point): Point => [10 + y / 10, 5 - x / 10, z / 10];
  return { id: "right", units: "cm", scale: 1, data: data.map(local),
    anchors: [local(anchors[0]), local(anchors[1]), local(anchors[2])] };
}

test("align two partial views, reject an outlier, and label an approved missing patch and both end caps", () => {
  const missing = 16;
  const left = points.filter((_, i) => i < 32 && i !== missing);
  const right = points.filter((_, i) => i >= 8 && i !== missing);
  const scans = [view([...left, [30, 0, 10]]), rotated(right)];
  const snapshot = structuredClone(scans);
  const result = reconstructHandle({ ...plan, fill: [missing] }, scans);
  if (!result.ok) throw new Error(result.reason);
  expect(result.registration[1]).toMatchObject({ observation: "right", units: "cm", residualMm: 0, overlapCells: 23 });
  expect(result.registration[1]!.transform.map(n => n || 0)).toEqual([0, -10, 0, 50, 10, 0, 0, -100, 0, 0, 10, 0]);
  expect(result.repairs.rejected).toHaveLength(1);
  expect(result.repairs.rejected[0]).toMatchObject({ observation: "left", index: 31 });
  expect(result.repairs.interpolated).toEqual([16]);
  expect(result.inferredFaces).toHaveLength(16 + 6);
  expect(result.mesh.points[16]).toEqual([8.5, 0, 20]);
  expect(result.observations[16]).toEqual([]);
  expect(result.uncertainty.sourceErrorMm).toBeNull();
  expect(result.uncertainty.maxResidualMm).toBeLessThan(1e-10);
  expect(inspectMesh(result.mesh).defects).toEqual([]);
  for (const [i, point] of points.entries()) {
    if (i === missing) continue;
    expect(result.mesh.points[i]!.every((value, axis) => Math.abs(value - point[axis]!) < 1e-10)).toBe(true);
  }
  expect(scans).toEqual(snapshot);
});

test("calibration cannot default unknown units, conflicting scale or degenerate anchors", () => {
  expect(reconstructHandle(plan, [{ ...view(), units: "unknown" } as unknown as Observation]))
    .toMatchObject({ ok: false, reason: "invalid-input" });
  expect(reconstructHandle(plan, [{ ...view(), scale: 2 }])).toMatchObject({ reason: "alignment", observation: "left" });
  expect(reconstructHandle(plan, [{ ...view(), anchors: [anchors[0], anchors[1], [10, 0, 1]] }]))
    .toMatchObject({ reason: "alignment" });
  expect(reconstructHandle(plan, [{ ...view(), anchors: [anchors[0], anchors[1], anchors[1]] }]))
    .toMatchObject({ reason: "invalid-input" });
  expect(reconstructHandle(plan, [{ ...view(), scale: 0 }])).toMatchObject({ reason: "invalid-input" });
  const half = points.map(([x, y, z]): Point => [x / 2, y / 2, z / 2]);
  expect(reconstructHandle(plan, [{ ...view(half), scale: 2, anchors: [anchors[0], [0, 0, 20], [5, 0, 0]] }]).ok).toBe(true);
});

test("calibrate unknown scale only when the independent radial mark agrees", () => {
  const half = points.map(([x, y, z]): Point => [x / 2, y / 2, z / 2]);
  const unknown: Observation = { ...view(half), scale: null, anchors: [anchors[0], [0, 0, 20], [5, 0, 0]] };
  const result = reconstructHandle(plan, [unknown]);
  if (!result.ok) throw Error(result.reason);
  expect(result.registration[0]).toMatchObject({ scale: 2, scaleSource: "calibrated", residualMm: 0 });
  expect(result.mesh.points[0]).toEqual(points[0]!);
  const provided = reconstructHandle(plan, [{ ...unknown, scale: 2 }]);
  if (!provided.ok) throw Error(provided.reason);
  expect(provided.registration[0]).toMatchObject({ scale: 2, scaleSource: "provided" });
  expect(provided.mesh).toEqual(result.mesh);
  const [origin, end] = unknown.anchors;
  expect(reconstructHandle(plan, [{ ...unknown, anchors: [origin, end, [4.8, 0, 0]] }]))
    .toMatchObject({ ok: false, reason: "alignment", observation: "left" });
  expect(reconstructHandle(plan, [{ ...unknown, anchors: [origin, end, end] }]))
    .toMatchObject({ ok: false, reason: "invalid-input" });
  expect(reconstructHandle(plan, [{ ...unknown, units: "unknown" } as unknown as Observation]))
    .toMatchObject({ ok: false, reason: "invalid-input" });
});

const check = (data: readonly Point[], patch: Partial<HandlePlan> = {}) => reconstructHandle({ ...plan, ...patch }, [view(data)]);

test("refuse ambiguous noise, disjoint views, unapproved holes and thin regions", () => {
  expect(check([...points, [15, 0, 0]])).toMatchObject({ reason: "noise", cells: [0] });
  expect(check([[6, 0, 1], ...points.slice(1)])).toMatchObject({ reason: "noise", cells: [0] });
  expect(check([[0.5, 0, 0], ...points.slice(1)])).toMatchObject({ reason: "thin", cells: [0] });
  expect(check(points.filter((_, i) => i !== 16))).toMatchObject({ reason: "hole", cells: [16] });
  expect(check(points.filter((_, i) => i !== 16 && i !== 17), { fill: [16, 17] })).toMatchObject({ reason: "hole" });
  expect(reconstructHandle(plan, [view(points.slice(0, 16)), rotated(points.slice(16))]))
    .toMatchObject({ reason: "overlap", observation: "right" });
});

test("reject malformed plans and exhausted budgets before returning any surface", () => {
  expect(check(points, { fill: [0] })).toMatchObject({ reason: "invalid-input" });
  expect(check(points, { maxSamples: 39 })).toMatchObject({ reason: "budget", observation: "left" });
  expect(check(points, { maxFaces: 79 })).toMatchObject({ reason: "budget" });
  expect(check(points, { sectors: 3 })).toMatchObject({ reason: "invalid-input" });
  expect(check(points, { toleranceMm: NaN })).toMatchObject({ reason: "invalid-input" });
  expect(check(points, { maxFaces: 99.5 })).toMatchObject({ reason: "invalid-input" });
  expect(check([[NaN, 0, 0]])).toMatchObject({ reason: "invalid-input" });
  expect(reconstructHandle(plan, [view(), view()])).toMatchObject({ reason: "invalid-input" });
  expect(check(points).ok).toBe(true);
});

test("mesh observations do not silently bridge a real opening with all corner samples present", () => {
  const indices: number[] = [];
  for (let i = 0; i < 32; i++) {
    const next = i % 8 === 7 ? i - 7 : i + 1;
    indices.push(i, next, next + 8, i, next + 8, i + 8);
  }
  const strip: Mesh = { points, indices, errorMm: 0, units: "mm", space: "design" };
  const result = reconstructHandle(plan, [view(strip)]);
  if (!result.ok) throw new Error(result.reason);
  expect(result.inferredFaces).toHaveLength(16);
  indices.splice(54, 6);
  expect(reconstructHandle(plan, [view(strip)])).toMatchObject({ reason: "hole", cells: [9, 10, 18] });
  expect(reconstructHandle(plan, [{ ...view(strip), units: "cm" }])).toMatchObject({ reason: "invalid-input" });
});
