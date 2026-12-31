import { expect, test } from "bun:test";
import { displayIndices } from "./draw-render.ts";

// The fixed 256 x 480 viewport at 160 px/mm covers ±0.8 mm in X and
// ±1.5 mm in Z. Y is depth, not a screen coordinate.
test("discard only triangles wholly beyond one side, keeping order and winding", () => {
  const points = new Float32Array([
    -2, 0, -2,  2, 0, -2,  2, 0, 2,  -2, 0, 2,
    -3, 0, 0,  3, 0, 0,  0, 0, -3,  0, 0, 3,
  ]);
  const ids = new Uint32Array([
    0, 3, 4,  2, 1, 0,  1, 2, 5,  0, 1, 6,  0, 3, 2,  2, 3, 7,
  ]);
  const original = ids.slice();
  const kept = displayIndices(points, ids, new Float32Array(8), { focus: [0, 0], framing: "detail" });
  // Both surviving triangles span the view with every corner outside.
  expect([...kept]).toEqual([2, 1, 0, 0, 3, 2]);
  expect(ids).toEqual(original);
});

test("keep the whole movable star, the viewport boundary and the one-pixel guard", () => {
  const points = new Float32Array([
    12, 2, 6,  12, -2, 4,  11, 0, 5,  13, 0, 5,
    10.8, 0, 5,  10.805, 0, 5,  10.81, 0, 5,
  ]);
  const ids = new Uint32Array([0, 1, 2, 1, 0, 3, 2, 0, 4, 2, 0, 5, 2, 0, 6]);
  const weights = new Float32Array(7);
  const draw = () => [...displayIndices(points, ids, weights, { focus: [10, 5], framing: "detail" })];
  expect(draw()).toEqual([2, 0, 4, 2, 0, 5]);
  weights[1] = 0.5;
  expect(draw()).toEqual([0, 1, 2, 1, 0, 3, 2, 0, 4, 2, 0, 5]);
  weights[1] = 0;
  expect(draw()).toEqual([2, 0, 4, 2, 0, 5]);
});
