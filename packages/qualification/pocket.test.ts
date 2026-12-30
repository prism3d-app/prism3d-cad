import { expect, test } from "bun:test";
import { centredOpeningMm } from "@prism3d/cad/qualification";

test("a square with a 10 mm diagonal accepts a centred insert of side-length diameter", () => {
  expect(centredOpeningMm(10, 4)).toBeCloseTo(Math.sqrt(50), 12);
});

test("an equilateral triangle has half the inscribed opening of its circumcircle", () => {
  expect(centredOpeningMm(10, 3)).toBeCloseTo(5, 12);
});

test("faceting can consume the entire allowance for a 6 mm magnet", () => {
  expect(centredOpeningMm(6.2, 12)).toBeLessThan(6);
  expect(centredOpeningMm(6.2, 64)).toBeCloseTo(6.192532, 6);
});

test.each([0, -1, Infinity, NaN])("rejects a diameter of %p", (value) => {
  expect(() => centredOpeningMm(value, 16)).toThrow(RangeError);
});

test.each([2, 4.5, NaN, Infinity, 2 ** 53])("rejects %p sides", (value) => {
  expect(() => centredOpeningMm(10, value)).toThrow(RangeError);
});
