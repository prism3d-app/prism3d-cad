import { expect, test } from "bun:test";
import { compare } from "./compare.mjs";

const free = [2, 3, 1, 15, 1, 15, 6, 3, 6];
const fixed = [0, -3, 4, 9, 4, 9, 9, -3, 9];
const valid = [...free, ...fixed];

test("admit small numerical differences without fixing the free rectangle's origin", () => {
  const result = compare(valid, valid.with(1, 3 + 1e-9));
  expect(result.observed.free.maxResidualMm).toBeGreaterThan(0);
  expect(result.observed.fixed.maxResidualMm).toBe(0);
  expect(result.maxDeltaMm).toBeLessThan(result.toleranceMm);
});

test("agreement cannot hide the wrong size, a displaced anchor or incorrect freedom", () => {
  const narrow = valid.with(3, 14).with(5, 14);
  const shifted = [...free, 0, ...free.slice(1)];
  for (const wrong of [narrow, shifted]) expect(() => compare(wrong, wrong)).toThrow("residual");
  expect(() => compare(valid, valid.with(0, 0))).toThrow("degrees of freedom");
});

test("reject translation drift, incomplete replies and nonfinite data", () => {
  const translated = [2, ...fixed.slice(1), ...fixed];
  expect(() => compare(valid, translated)).toThrow("disagreement");
  expect(() => compare(free, valid)).toThrow("complete records");
  expect(() => compare(valid, valid.with(4, NaN))).toThrow("non-finite");
});
