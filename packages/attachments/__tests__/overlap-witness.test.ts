import { expect, test } from "bun:test";
import { createPrimitive } from "@prism3d/cad/polygon";
import type { Mesh, Point } from "../../analysis/geometry.ts";
import { certifyOverlap } from "../dense-overlap.ts";
import type { Axis } from "../seat.ts";

const seam: Axis = { name: "collar", origin: [0, 0, 5], direction: [0, 0, 1] };

function box(dx: number, dy: number, dz: number): Mesh {
  const body = createPrimitive({ kind: "box", sizeMm: [4, 4, 2] });
  return { ...body, points: body.points.map(([x, y, z]): Point => [x + dx, y + dy, z + dz]) };
}

test("certify a common ball, not just close surfaces or matching extents", () => {
  const mount = box(0, 0, 0);
  const check = (offset: Point, centre: Point) => certifyOverlap(mount, box(...offset), seam, centre, 0.125, 0.02, 0.001);
  expect(check([0, 0, 1], [0, 0, 1.5])).toBe(true);
  expect(check([0, 0, 2.01], [0, 0, 2])).toBe(false); // gap
  expect(check([0, 0, 2], [0, 0, 2])).toBe(false); // shared face
  expect(check([4, 0, 2], [2, 0, 2])).toBe(false); // shared edge
  expect(check([4, 4, 2], [2, 2, 2])).toBe(false); // shared vertex
});

test("conversion and result allowances reserve room both at the witness and below the collar", () => {
  const mount = box(0, 0, 0), foot = box(0, 0, 1);
  expect(certifyOverlap(mount, foot, seam, [0, 0, 1.86], 0.125, 0.01, 0.001)).toBe(true);
  expect(certifyOverlap(mount, foot, seam, [0, 0, 1.86], 0.125, 0.02, 0.001)).toBe(false);
  const tooClose: Axis = { ...seam, origin: [0, 0, 2.02] };
  expect(certifyOverlap(mount, foot, tooClose, [0, 0, 1.5], 0.125, 0.02, 0.001)).toBe(false);
});
