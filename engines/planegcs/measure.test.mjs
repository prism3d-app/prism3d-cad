import { expect, test } from "bun:test";
import { dimensions, measureBracket, unchanged } from "./measure.mjs";

const solved = {
  points: [
    ["origin", 0, 0], ["toe", 48, 0], ["rear", 48, 24], ["back", 0, 24],
    ["axis", 36, 12], ["end", 48, 4], ["elbow", 4, 4], ["cap", 4, 20], ["top", 0, 20],
  ],
  radii: [["hole", 4]], freedom: { across: false, up: false, internal: 0 }, displacement: [0, 0], maxResidualMm: 0,
};

test("the side and plan agree on the common baseline and bore clearance", () => {
  expect(measureBracket(solved)).toEqual({ topologyValid: true, measurements: dimensions(48, 8) });
  expect(unchanged(solved, structuredClone(solved))).toBe(true);
});

test("a wrong axis can keep the same diameter and plausible profile topology", () => {
  const shifted = structuredClone(solved);
  shifted.points[4][1] = 35;
  const result = measureBracket(shifted);
  expect(result.topologyValid).toBe(true);
  expect(result.measurements.diameter).toBe(8);
  expect(result.measurements.setback).toBe(13);
  expect(result.measurements).not.toEqual(dimensions(48, 8));
});

test("reject a clipped hole, a displaced protected leg and missing or duplicate identities", () => {
  const clipped = structuredClone(solved);
  clipped.points[4][1] = 44;
  expect(measureBracket(clipped).topologyValid).toBe(false);
  const displaced = structuredClone(solved);
  displaced.points[7][1] = 5;
  expect(unchanged(solved, displaced)).toBe(false);
  expect(measureBracket(displaced).topologyValid).toBe(false);
  expect(() => measureBracket({ ...solved, radii: [["other", 4]] })).toThrow();
  expect(() => measureBracket({ ...solved, points: [...solved.points, solved.points[0]] })).toThrow();
  expect(() => measureBracket({ ...solved, freedom: { ...solved.freedom, up: true } })).toThrow();
  expect(() => measureBracket({ ...solved, displacement: [1, 0] })).toThrow();
});
