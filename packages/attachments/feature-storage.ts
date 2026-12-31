import { clearance } from "../analysis/distance.ts";
import { decodeMesh, encodeMesh, type Mesh } from "../analysis/geometry.ts";
import { inspectMesh } from "../analysis/inspect.ts";
import type { makeFeature } from "./feature.ts";

// At |coordinate| <= 1024 mm, allow for two independently rounded sides.
export const socketReserveMm = 0.000125;

export function clearanceLower(a: Mesh, b: Mesh) {
  const gap = clearance(a, b);
  return gap.distanceMm - gap.errorMm;
}

// makeFeature concatenates stock vertices then feature corners. Read both
// subsets back from our own encoding, never from a caller-supplied result.
export function storeFeature(feature: ReturnType<typeof makeFeature>) {
  const bytes = encodeMesh(feature.body.points, feature.body.indices);
  const mesh = decodeMesh(bytes, 0);
  const { volumeMm3 } = inspectMesh(mesh);
  if (volumeMm3 === null) throw new RangeError("Invalid stored part");
  const offset = feature.stock.points.length;
  const stock = { ...feature.stock, points: mesh.points.slice(0, offset) };
  const skin = { ...feature.skin, points: mesh.points.slice(offset) };
  return { bytes, mesh, volumeMm3, stock, skin, wallLowerMm: clearanceLower(stock, skin) };
}
