import { expect, test } from "bun:test";
import { inspectMesh, type Defect, type Mesh, type Point } from "@prism3d/cad/analysis";
import { intersects } from "../distance.ts";
import { boxDistanceSquared, triangles } from "../geometry.ts";
import { visitOverlaps } from "../overlap.ts";

// Exhaustive control: no spatial ordering or candidate filtering in the
// intersection oracle. Compare original face IDs, multiplicity and order.
function compare(mesh: Mesh) {
  const before = structuredClone(mesh);
  const faces = triangles(mesh);
  const boxes: number[] = [], defects: Defect[] = [];
  for (const a of faces) {
    for (const b of faces) {
      if (a.face >= b.face) continue;
      if (!boxDistanceSquared(a, b)) boxes.push(a.face * faces.length + b.face);
      if (intersects(a, b)) defects.push({ kind: "self-intersection", faces: [a.face, b.face] });
    }
  }
  const candidates: number[] = [];
  visitOverlaps(faces, (a, b) => {
    candidates.push(Math.min(a.face, b.face) * faces.length + Math.max(a.face, b.face));
  });
  expect(candidates.sort((a, b) => a - b)).toEqual(boxes);
  const report = inspectMesh(mesh);
  expect(report.defects.filter(d => d.kind === "self-intersection")).toEqual(defects);
  expect(mesh).toEqual(before);
}

function independent(points: Point[]): Mesh {
  return { space: "design", units: "mm", errorMm: 0, points, indices: points.map((_, i) => i) };
}

test("shuffled sheets retain exact endpoint contacts and reject even subnormal gaps on each axis", () => {
  const tiny = 2 ** -149;
  const points = [4, 0, tiny, 1, -4, 0, -tiny, 4].flatMap((z): Point[] =>
    [[-2, 1, z], [1, -2, z], [2, 2, z]]);
  points.push([2, 2, 1], [3, 3, 4], [2, 3, 4], [0, 0, -4], [0, 0, 4], [3, 0, 4]);
  for (let i = 0; i < 3; i++) {
    compare(independent(points));
    for (const [j, [x, y, z]] of points.entries()) points[j] = [z, x, y];
  }
});

test("sparse and crowded projections agree with all-pairs checks under translation and ties", () => {
  const points: Point[] = [];
  for (let i = 0; i < 40; i++) {
    const x = 999980 + (i * 7) % 13, y = -999980 + (i * 5) % 11, z = i % 4;
    points.push([x, y, z], [x + 3, y, z + (i % 3)], [x, y + 4, z - 1]);
  }
  compare(independent(points));
  compare(independent(Array.from({ length: 24 }, (): Point[] => [[0, 0, 0], [1, 0, 0], [0, 1, 0]]).flat()));
});

test("indexed shared edges are not intersections but adjacent folds are", () => {
  const points: Point[] = [[0, 0, 0], [4, 0, 0], [0, 4, 0], [4, 4, 0], [1, 1, 0], [0, 0, 1]];
  compare({ ...independent(points), indices: [1, 3, 2, 0, 1, 2, 1, 0, 4, 0, 2, 5, 0, 1, 2] });
});

test("a full stack has no candidate pairs, and refusal does not poison a retry", () => {
  const mesh = independent(Array.from({ length: 1024 }, (_, i): Point[] =>
    [[0, 0, i], [1, 0, i], [0, 1, i]]).flat());
  expect(() => inspectMesh({ ...mesh, indices: [...mesh.indices, 0, 1, 2] })).toThrow(RangeError);
  let count = 0;
  visitOverlaps(triangles(mesh), () => count++);
  expect(count).toBe(0);
  const report = inspectMesh(mesh);
  expect(report.components).toHaveLength(1024);
  expect(report.volumeMm3).toBeNull();
});
