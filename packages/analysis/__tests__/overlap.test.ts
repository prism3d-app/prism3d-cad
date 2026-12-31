import { expect, test } from "bun:test";
import { inspectMesh, type Defect, type Mesh, type Point } from "@prism3d/cad/analysis";
import { faceGap, intersects } from "../distance.ts";
import { boxDistanceSquared, triangle, triangles, type Triangle } from "../geometry.ts";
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

// Count intervals directly, without ranks. Sort only on the winning axis
// and check the exact sequence, including which operand comes first.
function checkSweep(faces: Triangle[]) {
  const counts = [0, 0, 0];
  for (const [i, a] of faces.entries()) {
    for (const b of faces.slice(i + 1)) {
      a.box.forEach(({ min, max }, axis) => {
        if (min <= b.box[axis]!.max && max >= b.box[axis]!.min) counts[axis] = counts[axis]! + 1;
      });
    }
  }
  const pairs = Math.min(...counts), axis = counts.indexOf(pairs);
  const sorted = [...faces].sort((a, b) => Number(a.box[axis]!.min - b.box[axis]!.min));
  const expected: number[][] = [];
  for (const [i, a] of sorted.entries()) {
    for (const b of sorted.slice(i + 1)) {
      if (!boxDistanceSquared(a, b)) expected.push([a.face, b.face]);
    }
  }
  const actual: number[][] = [];
  const charges: number[] = [];
  visitOverlaps(faces, (a, b) => actual.push([a.face, b.face]), n => charges.push(n));
  expect(charges).toEqual([pairs]);
  expect(actual).toEqual(expected);
}

test("nested intervals, equal endpoints and sparse face IDs preserve the exact sweep order", () => {
  // The one-unit gaps at this magnitude disappear in a binary64 conversion.
  const offset = 1n << 160n;
  const faces = [[4, 6], [0, 9], [4, 4], [7, 8], [1, 4], [0, 3], [4, 7]].map(([a, b], i) => {
    const low = offset + BigInt(a!), high = offset + BigInt(b!);
    return triangle([[low, 0n, 0n], [high, 2n, 0n], [low, 0n, 2n]], [0, 1, 2], 1000 - 7 * i);
  });
  checkSweep(faces);
  checkSweep([...faces].reverse());
  checkSweep(faces.slice(2, 4));
  // All axes tie on pair count; X starts differ while Y and Z starts tie.
  checkSweep(faces.slice(0, 3));
  checkSweep([]);
});

test("a projected count wider than uint32 is charged before any pair visit", () => {
  const face = triangles(independent([[0, 0, 0], [0, 1, 0], [1, 0, 0]]))[0]!;
  const faces = Array<Triangle>(100_000).fill(face);
  let projected = 0;
  expect(() => visitOverlaps(faces, () => { throw Error("visited"); }, pairs => {
    projected = pairs;
    throw Error("over budget");
  })).toThrow("over budget");
  expect(projected).toBe(4_999_950_000);
});

test("shuffled sheets retain exact endpoint contacts and reject even subnormal gaps on each axis", () => {
  const tiny = 2 ** -149;
  const points = [4, 0, tiny, 1, -4, 0, -tiny, 4].flatMap((z): Point[] =>
    [[-2, 1, z], [1, -2, z], [2, 2, z]]);
  points.push([2, 2, 1], [3, 3, 4], [2, 3, 4], [0, 0, -4], [0, 0, 4], [3, 0, 4]);
  for (let i = 0; i < 3; i++) {
    const mesh = independent(points);
    compare(mesh);
    checkSweep(triangles(mesh));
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

test("only shared indices may touch a separating plane, in either winding", () => {
  const tiny = 2 ** -149;
  const base: Point[] = [[0, 0, 0], [4, 0, 0], [0, 4, 0]];
  function check(extra: Point[], other: number[], expected: boolean) {
    const mesh = independent([...base, ...extra]);
    for (const left of [[0, 1, 2], [2, 1, 0]]) {
      for (const right of [other, [...other].reverse()]) {
        const [a, b] = triangles({ ...mesh, indices: [...left, ...right] });
        expect(intersects(a!, b!)).toBe(expected);
        expect(intersects(b!, a!)).toBe(expected);
      }
    }
  }
  check([[1, 1, tiny], [2, 1, tiny]], [0, 3, 4], false);
  check([[1, 1, -tiny]], [0, 1, 3], false);
  check([[1, 1, tiny], [1, 1, -tiny]], [0, 3, 4], true); // straddles beyond the shared vertex
  check([[1, 1, 0], [2, 1, tiny]], [0, 3, 4], true); // extra contact on the plane
  check([[0, 0, 0], [1, 1, tiny]], [1, 3, 4], true); // same position, different ID
  check([[1, 1, 0]], [0, 1, 3], true); // coplanar fold
  check([], [2, 0, 1], true);
});

test("two planes through one indexed corner overlap only along matching rays", () => {
  // The planes meet on X. Each section can run along a boundary edge
  // or through the interior, including with an almost coplanar tilt.
  const tiny = 2 ** -149;
  function orders(i: number, j: number) {
    return [[0, i, j], [i, j, 0], [j, 0, i]].flatMap(ids => [ids, [...ids].reverse()]);
  }
  function check(y: number, z: number, x: number) {
    const mesh = independent([[0, 0, 0], [2, y, 0], [2, 1, 0], [x, z === 0 ? 0 : -1, z], [x, 1, tiny]]);
    for (const left of orders(1, 2)) for (const right of orders(3, 4)) {
      const report = inspectMesh({ ...mesh, indices: [...left, ...right] });
      expect(report.defects.filter(d => d.kind === "self-intersection")).toEqual(
        x > 0 ? [{ kind: "self-intersection", faces: [0, 1] }] : [],
      );
    }
  }
  for (const x of [-1, 1]) {
    check(0, 0, x);
    check(0, -tiny, x);
    check(-1, 0, x);
    check(-1, -tiny, x);
  }
});

test("edge vectors belong to their exact face, not to a reused face ID", () => {
  const first = triangle([[0n, 0n, 0n], [2n, 0n, 0n], [0n, 3n, 0n]], [0, 1, 2], 0);
  const moved = triangle([first.corners[0]!, [0n, 0n, 2n], first.corners[2]!], first.ids, first.face);
  const edges = first.edges;
  expect(edges[0]!.inward).toEqual([0n, 12n, 0n]);
  expect(moved.edges[0]!.direction).toEqual([0n, 0n, 2n]);
  expect(first.edges).toBe(edges);
  expect(first.edges[0]!.direction).toEqual([2n, 0n, 0n]);
});

test("edge-only crossings survive plane and edge permutations without a corner inside", () => {
  const tiny = 2 ** -149;
  const floor: Point[] = [[0, 0, 0], [4, 0, 0], [0, 4, 0]];
  function check(other: Point[], contact: boolean) {
    for (let i = 0; i < 3; i++) {
      const rotated = other.slice(i).concat(other.slice(0, i));
      const mesh = independent([...floor, ...rotated]);
      const [a, b] = triangles(mesh);
      expect(intersects(a!, b!)).toBe(contact);
      expect(intersects(b!, a!)).toBe(contact);
      expect(inspectMesh(mesh).defects.some(d => d.kind === "self-intersection")).toBe(contact);
    }
  }
  // No vertex lies on the opposite triangle; two sides of the floor
  // pierce the other triangle at the boundary of its in-plane edge.
  check([[1, -1, 0], [1, 5, 0], [1, 2, tiny]], true);
  check([[1, -1, tiny], [1, 5, tiny], [1, 2, 2 * tiny]], false);
  // The only common point is strictly inside an edge of each triangle.
  check([[1, -1, -tiny], [1, 1, tiny], [1, -1, tiny]], true);
  check([[1, -2, -tiny], [1, 1, tiny], [1, -2, tiny]], false);
  // No plane piercing in either direction; coplanar edge tests decide.
  check([[-1, 1, 0], [5, 1, 0], [2, -1, 0]], true);
  check([[3, 2, 0], [5, 3, 0], [4, 4, 0]], false);
});

test("independent tilted triangles agree with exact zero clearance, without rounding", () => {
  // Equal coordinates in different faces are deliberately not welded.
  // Every box includes the origin, so the sweep cannot filter these cases.
  const levels = [-1, -(2 ** -149), 0, 2 ** -149, 1];
  const faces = triangles(independent(levels.flatMap(z => levels.flatMap((tilt): Point[] => [
    [-2, -2, z], [2, 0, tilt], [0, 2, -z],
  ]))));
  for (const a of faces) {
    for (const b of faces.slice(a.face + 1)) {
      const touching = faceGap(a, b).n === 0n;
      expect(intersects(a, b)).toBe(touching);
      expect(intersects(b, a)).toBe(touching);
    }
  }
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
