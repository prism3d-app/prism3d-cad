import { expect, test } from "bun:test";
import { encodeMesh } from "../../analysis/geometry.ts";
import { placeMesh, validAssemblyAxes } from "../dense-pose.ts";

test("admit only right-handed signed axes", () => {
  for (const axes of [undefined, [1, 2, 3], [3, 2, -1], [-3, 2, 1], [-1, -2, 3]]) {
    expect(validAssemblyAxes(axes)).toBe(true);
  }
  for (const axes of [[3, 2, 1], [1, 1, -2], [-1, -2, -3], [0, 2, 3], [1, 2, 4],
    [1, 2.5, 3], [1, "2", 3], [1, 2, 3, 4], Array(3), null]) {
    expect(validAssemblyAxes(axes)).toBe(false);
  }
});

test("quarter-turn changes only float32 positions and its inverse is byte-exact", () => {
  const positions = [[2 ** -149, -4, 0], [3, 2, 1], [1, 2, -3]] as const;
  const unplaced = encodeMesh(positions, [2, 0, 1]);
  const posed = unplaced.slice();
  expect(placeMesh(posed, [3, 2, -1])).toBe(posed);
  expect(posed).toEqual(encodeMesh([[0, -4, -(2 ** -149)], [1, 2, -3], [-3, 2, -1]], [2, 0, 1]));
  expect(placeMesh(posed, [-3, 2, 1])).toEqual(unplaced);
});
