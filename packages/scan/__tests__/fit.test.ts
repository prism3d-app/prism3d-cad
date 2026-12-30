import { expect, test } from "bun:test";
import { fitMount, reconstructHandle, type MountSelection, type Witness } from "@prism3d/cad/scan";

function rim(observation: string, x: number, z: number, radius = 2): Witness[] {
  return Array.from({ length: 12 }, (_, index) => {
    const angle = index * Math.PI / 6;
    return { observation, index, point: [x + radius * Math.cos(angle), radius * Math.sin(angle), z] };
  });
}

const left = { name: "mount/left", near: rim("l-top", -6, 4), far: rim("l-bottom", -6, 0) };
const right = { name: "mount/right", near: rim("r-top", 6, 4), far: rim("r-bottom", 6, 0) };
const selection: MountSelection = {
  space: "design", units: "mm", plane: rim("seat", 0, 4, 12), holes: [left, right], toleranceMm: 0.05,
};

test("fit the registered seat and two named cylinders with coverage and witness residuals", () => {
  const result = fitMount(selection);
  if (!result.ok) throw new Error(result.reason);
  expect(result.seat).toMatchObject({ z: 4, normal: [0, 0, 1], maxResidualMm: 0 });
  expect(result.spacingSource).toBe("fitted");
  expect(result.spacingMm).toBeCloseTo(12);
  for (const bore of result.fitted) {
    expect(bore.axis).toEqual([0, 0, -1]);
    expect(bore.depthMm).toBe(4);
    expect(bore.diameterMm).toBeCloseTo(4);
    expect(bore.maxResidualMm).toBeLessThan(1e-10);
    expect(bore.confidence.largestGapDeg).toBeCloseTo(30);
    expect(bore.confidence.sampleCount).toBe(24);
  }
});

test("change spacing without refitting or mutating the original grip or selected samples", () => {
  const scan = reconstructHandle({
    rings: 3, sectors: 12, lengthMm: 40, calibrationMm: 10, toleranceMm: 0.05,
    minimumRadiusMm: 3, fill: [13], capEnds: true, maxFaces: 72, maxSamples: 36,
  }, [{
    id: "grip", scale: 1, units: "mm", anchors: [[0, 0, 0], [0, 0, 40], [10, 0, 0]],
    data: [6, 8, 6].flatMap((r, i) => rim("grip", 0, i * 20, r).map(s => s.point)).filter((_, i) => i !== 13),
  }]);
  if (!scan.ok) throw new Error(scan.reason);
  const original = structuredClone({ scan, selection });
  const changed = { ...right, confirmedDiameterMm: 4.2 };
  for (const holes of [[left, changed], [changed, left]] as const) {
    const result = fitMount({ ...selection, holes, spacing: { fixed: left.name, confirmedMm: 14 } });
    if (!result.ok) throw new Error(result.reason);
    const moved = result.sketch.find(s => s.name === right.name)!;
    expect(result.spacingMm).toBeCloseTo(12);
    expect(result.proposedSpacingMm).toBe(14);
    expect(result.spacingSource).toBe("confirmed");
    expect(moved.center[0]).toBeCloseTo(8);
    expect(moved.diameterSource).toBe("confirmed");
    expect(moved.diameterMm).toBe(4.2);
    expect(moved.deviation.find(s => s.observation === "r-top" && s.index === 6)?.distanceMm).toBeCloseTo(1.9);
    expect(result.sketch.find(s => s.name === left.name)?.center[0]).toBeCloseTo(-6);
    expect(result.unmeasuredErrorMm).toBeNull();
  }
  expect({ scan, selection }).toEqual(original);
});

test("no guesses from a partial arc, crossed rim pairing or conflicting confirmations", () => {
  const first = (patch: Partial<typeof left>) => fitMount({ ...selection, holes: [{ ...left, ...patch }, right] });
  expect(first({ near: left.near.slice(0, 4) })).toMatchObject({ reason: "insufficient", region: left.name });
  expect(first({ near: left.near.slice(0, 7) })).toMatchObject({ reason: "insufficient" });
  expect(first({ far: rim("crossed", 6, 0) })).toMatchObject({ reason: "ambiguous" });
  expect(first({ far: rim("flat", -6, 4) })).toMatchObject({ reason: "insufficient" });
  expect(first({ far: right.far })).toMatchObject({ reason: "ambiguous" });
  expect(first({ name: right.name })).toMatchObject({ reason: "ambiguous" });
  expect(first({ near: rim("l-top", -6, 3.5) })).toMatchObject({ reason: "residual" });
  expect(first({ far: rim("backwards", -6, 8) })).toMatchObject({ reason: "ambiguous", region: "spacing" });
  expect(fitMount({ ...selection, spacing: { fixed: left.name, confirmedMm: 3 } })).toMatchObject({ reason: "interference" });
  expect(fitMount({ ...selection, spacing: { fixed: "gone", confirmedMm: 12 } })).toMatchObject({ reason: "invalid-input" });
});

test("reject malformed, collinear and nonplanar observations; then retry with the same selection", () => {
  const patch = (plane: Witness[]) => fitMount({ ...selection, plane });
  expect(patch([])).toMatchObject({ reason: "insufficient", region: "plane" });
  expect(patch(selection.plane.map(s => ({ ...s, point: [s.index, 0, 4] })))).toMatchObject({ reason: "insufficient" });
  expect(patch(selection.plane.map(s => ({ ...s, point: [s.point[0], s.point[1], s.index] })))).toMatchObject({ reason: "residual" });
  expect(patch([{ observation: "lost", point: [NaN, 0, 0], index: 0 }])).toMatchObject({ reason: "invalid-input" });
  expect(patch([{ observation: "lost", point: [0, 0, 0], index: -1 }])).toMatchObject({ reason: "invalid-input" });
  expect(fitMount({ ...selection, holes: [{ ...left, confirmedDiameterMm: -1 }, right] })).toMatchObject({ reason: "invalid-input" });
  expect(fitMount({ ...selection, toleranceMm: 0 })).toMatchObject({ reason: "invalid-input" });
  expect(fitMount(selection).ok).toBe(true);
});
