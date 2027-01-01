import { clearance } from "../analysis/distance.ts";
import { decodeMesh, encodeMesh, type Mesh } from "../analysis/geometry.ts";
import { inspectMesh } from "../analysis/inspect.ts";
import type { makeFeature } from "./feature.ts";
import type { LocalLayout } from "./dense-local.ts";

// At |coordinate| <= 1024 mm, allow for two independently rounded sides.
export const socketReserveMm = 0.000125;

export function clearanceLower(a: Mesh, b: Mesh) {
  const gap = clearance(a, b);
  return gap.distanceMm - gap.errorMm;
}

function featureSlices(mesh: Mesh, { stockTriangles, stockVertices }: LocalLayout, skinTriangles: number) {
  if (![stockTriangles, stockVertices, skinTriangles].every(n => Number.isSafeInteger(n) && n > 0)
    || stockVertices >= mesh.points.length || 3 * (stockTriangles + skinTriangles) >= mesh.indices.length) {
    throw new RangeError("Invalid stored feature layout");
  }
  const stock = { ...mesh, points: mesh.points.slice(0, stockVertices), indices: mesh.indices.slice(0, 3 * stockTriangles) };
  const skin = { ...mesh, points: mesh.points.slice(stockVertices),
    indices: mesh.indices.slice(-3 * skinTriangles).map(id => id - stockVertices) };
  return { stock, skin };
}

// makeFeature writes the stock first and the feature skin last. The middle
// triangles bridge the seat. Don't use that annulus as a clearance witness.
export function readStoredFeature(bytes: Uint8Array<ArrayBuffer>, layout: LocalLayout, skinTriangles: number, maxFaces: number) {
  const mesh = decodeMesh(bytes, 0);
  if (mesh.indices.length / 3 > maxFaces) throw new RangeError("Local output exceeds face limit");
  const { volumeMm3 } = inspectMesh(mesh);
  if (volumeMm3 === null) throw new RangeError("Invalid stored part");
  const { stock, skin } = featureSlices(mesh, layout, skinTriangles);
  return { bytes, mesh, layout, volumeMm3, stock, skin, wallLowerMm: clearanceLower(stock, skin) };
}

export function storeFeature(feature: ReturnType<typeof makeFeature>) {
  const bytes = encodeMesh(feature.body.points, feature.body.indices);
  const layout = { stockTriangles: feature.stock.indices.length / 3, stockVertices: feature.stock.points.length };
  return readStoredFeature(bytes, layout, feature.skin.indices.length / 3, feature.body.indices.length / 3);
}
