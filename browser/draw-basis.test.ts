import { expect, test } from "bun:test";
import { coefficients, type Mode } from "./draw-basis.ts";

// Three unequal, perpendicular triangles at one selected vertex. The
// remaining vertices touch unselected triangles and must stay fixed.
const points = new Float32Array([1, 1, 1, 3, 1, 1, 1, 4, 1, 1, 1, 7]);
const indices = new Uint32Array([0, 1, 2, 2, 3, 0, 1, 0, 3]);
const weights = new Float32Array([0.5, 0, 0, 0]);

function basis(mode: Mode) {
  return coefficients(mode, points, indices, [2, 0, 1], weights);
}

test("inflate and deflate share an area-weighted normal, independent of mask strength", () => {
  const normal = basis("inflate")!;
  const length = Math.sqrt(14);
  expect(normal).toEqual(new Float32Array([3 / length, 2 / length, 1 / length, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
  expect(basis("deflate")).toEqual(normal);
  expect(weights[0]).toBe(0.5);
});

test("smoothing coefficients are relative to the source, not the world origin", () => {
  expect(basis("smooth")).toEqual(new Float32Array([2 / 3, 1, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
});

test("directed tools need no per-vertex vectors and ambiguous normals refuse", () => {
  for (const mode of ["draw", "grab", "flatten"] as const) expect(basis(mode)).toBeNull();
  const cancelling = new Uint32Array([0, 1, 2, 0, 2, 1]);
  expect(() => coefficients("inflate", points, cancelling, [0, 1], weights)).toThrow("Undefined display normal");
});
