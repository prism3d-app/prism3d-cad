import assert from "node:assert/strict";
import { decodeMesh } from "@prism3d/cad/analysis";
import { boundary } from "../clipper2/compare.mjs";

function feet(bytes) {
  const mesh = decodeMesh(Uint8Array.from(bytes), 0);
  const points = [], indices = [], mapped = new Map();
  const vertex = id => {
    if (!mapped.has(id)) mapped.set(id, points.push(mesh.points[id]) - 1);
    return mapped.get(id);
  };
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const ids = mesh.indices.slice(i, i + 3);
    // The stock feet and magnet pockets are wholly below the cut's floor.
    if (ids.every(id => mesh.points[id][2] <= 4.75)) indices.push(...ids.map(vertex));
  }
  return { ...mesh, points, indices };
}

export function checkRecessFeet(stock, cut) {
  const before = feet(stock), after = feet(cut);
  const protectedBoundary = boundary(before);
  assert.ok(protectedBoundary.size > 0, "Expected protected foot surfaces");
  assert.deepEqual(boundary(after), protectedBoundary);
  return { orientedBoundaryExact: true, stockFaces: before.indices.length / 3, cutFaces: after.indices.length / 3 };
}
