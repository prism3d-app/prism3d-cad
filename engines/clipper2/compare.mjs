import assert from "node:assert/strict";
import { decodeMesh, inspectMesh } from "@prism3d/cad/analysis";
import { cross, triangles } from "../../packages/analysis/geometry.ts";
import { checkTopology } from "../../packages/qualification/mesh.ts";

function gcd(a, b) {
  while (b) [a, b] = [b, a % b];
  return a < 0n ? -a : a;
}

function primitive(v) {
  const factor = v.reduce(gcd);
  return v.map(x => x / factor);
}

// Oriented boundary of each planar patch, independent of the triangulation.
// Along each exact line, adjacent intervals telescope and internal edges
// cancel. A different plane, crease, opening or winding changes the map.
export function boundary(mesh) {
  const changes = new Map();
  function event(key, delta) {
    const value = (changes.get(key) ?? 0) + delta;
    if (value) changes.set(key, value);
    else changes.delete(key);
  }
  for (const { normal, edges } of triangles(mesh)) {
    const plane = primitive(normal);
    for (const { start, end, direction } of edges) {
      const axis = primitive(direction);
      const line = axis.find(x => x !== 0n) > 0n ? axis : axis.map(x => -x);
      const key = `${plane}:${line}:${cross(start, line)}`;
      event(`${key}:${start}`, 1);
      event(`${key}:${end}`, -1);
    }
  }
  return changes;
}

function retained(points, test) {
  const corner = (x, y, z) => assert.ok(points.some(p => p[0] === x && p[1] === y && p[2] === z));
  if (test.label === "upper") {
    corner(1, 1, 2);
    corner(3, 3, 4);
  } else if (test.label) {
    corner(0, 0, 0);
    corner(4, 4, 4);
  } else {
    const kept = test.operation === "intersection" ? [[1, 1], [1, 2]] : [[4, 2], [3, 3]];
    for (const [x, y] of kept) for (const z of [0, 2]) corner(x, y, z);
  }
}

export function inspect(bytes, test) {
  const mesh = decodeMesh(bytes, 0);
  const { points, indices } = mesh;
  const report = inspectMesh(mesh);
  assert.deepEqual(report.defects, []);
  assert.equal(report.components.length, 1);
  assert.equal(checkTopology(points.length, indices), test.euler ?? 2);
  const axes = [0, 1, 2].map(i => points.map(p => p[i]));
  const bounds = [...axes.map(a => Math.min(...a)), ...axes.map(a => Math.max(...a))];
  const boundsErrorMm = Math.max(...bounds.map((x, i) => Math.abs(x - test.bounds[i])));
  const volumeMm3 = report.volumeMm3;
  assert.ok(boundsErrorMm <= 0.0001 && Math.abs(volumeMm3 - test.volume) <= 0.001);
  retained(points, test);
  const measurements = { volumeMm3, boundsErrorMm };
  if (test.label === "thin") {
    // The through-hole wall at x=1/64 spans the stock depth and y=1..3.
    const wall = points.filter(([x]) => x === 1 / 64);
    for (const z of [0, 4]) for (const y of [1, 3]) {
      assert.ok(wall.some(p => p[1] === y && p[2] === z));
    }
    measurements.wallMm = Math.min(...wall.map(p => p[0])) - bounds[0];
  }
  return { measurements, boundary: boundary(mesh), components: report.components.length, faces: indices.length / 3 };
}
