import { expect, test } from "bun:test";
import { decodeMesh } from "@prism3d/cad/analysis";
import { createPrimitive, refineRegion, selectRegion } from "@prism3d/cad/polygon";
import { box } from "../manifold/cases.mjs";
import { boundary, inspect } from "./compare.mjs";

test("an interior retriangulation has the same oriented boundary, a shifted wall does not", () => {
  const original = createPrimitive({ kind: "box", sizeMm: [6, 6, 6] });
  const patch = selectRegion(original, { kind: "faces", ids: [0] });
  const refined = refineRegion(original, patch, { kind: "subdivide" }, { maxFaces: 14, maxDeviationMm: 0 });
  expect(boundary(original)).toEqual(boundary(refined.mesh));
  expect(boundary(original)).not.toEqual(boundary(decodeMesh(box(-3, -3, 0.01, 6, 6, 6), 0)));
});

test("a closed mesh cannot hide wrong dimensions or a missing through-hole", () => {
  const cube = box(0, 0, 0, 4, 4, 4);
  const fixture = { label: "touch", volume: 64, bounds: [0, 0, 0, 4, 4, 4] };
  expect(inspect(cube, fixture).components).toBe(1);
  expect(() => inspect(cube, { ...fixture, volume: 63 })).toThrow();
  expect(() => inspect(cube, { ...fixture, label: "thin", euler: 0 })).toThrow();
});
