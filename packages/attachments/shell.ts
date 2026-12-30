import { clearance } from "../analysis/distance.ts";
import { cross, roundingMm, vector, type Mesh, type Point } from "../analysis/geometry.ts";
import { checkBudget } from "../polygon/region.ts";
import { positive } from "./feature.ts";
import { seat, solid, type Axis } from "./seat.ts";

export interface Shell {
  readonly axis: Axis;
  readonly thicknessMm: number;
  readonly toleranceMm: number;
  readonly maxFaces: number;
}

function contract(point: Point, origin: Point, thickness: number): Point {
  const [x, y, z] = point;
  const dx = origin[0] - x, dy = origin[1] - y, dz = origin[2] - z;
  const distance = Math.hypot(dx, dy, dz);
  if (distance <= thickness) throw new RangeError("Collapsed shell");
  const t = thickness / distance;
  return [x + t * dx, y + t * dy, z + t * dz];
}

function thicknessBounds(stock: Mesh, inner: Mesh) {
  // The closest pair bounds from below, even at non-corresponding faces.
  // Barycentric interpolation of each displacement bounds from above on
  // both corresponding triangles, not just at the measured vertices.
  const gap = clearance(stock, inner);
  const spans = stock.points.map(([x, y, z], i) => {
    const p = inner.points[i]!;
    return Math.hypot(x - p[0], y - p[1], z - p[2]);
  });
  return { lowerMm: gap.distanceMm - gap.errorMm, upperMm: Math.max(...spans) + roundingMm };
}

/** Open the selected seat, shrink the freeform skin radially, and close
 * the lip. Decline if this construction cannot meet the requested band. */
export function hollow(mesh: Mesh, { axis, thicknessMm, toleranceMm, maxFaces }: Shell) {
  positive(thicknessMm, toleranceMm);
  if (toleranceMm >= thicknessMm) throw new RangeError("Thickness band includes zero");
  const { stock, loop, basis } = seat(mesh, axis, false, maxFaces);
  checkBudget(2 * (stock.indices.length / 3 + loop.length), maxFaces);
  const inner = { ...stock, points: stock.points.map(p => contract(p, axis.origin, thicknessMm)) };
  const count = stock.points.length;
  const indices = [...stock.indices, ...inner.indices.map(i => count + i).reverse()];
  loop.forEach((a, i) => {
    const b = loop[(i + 1) % loop.length]!;
    const p = vector(basis.local(stock.points[a]!)), q = vector(basis.local(stock.points[b]!));
    if (cross(p, q)[2] <= 0n) throw new RangeError("Axis outside opening");
    indices.push(a, b, count + b, a, count + b, count + a);
  });
  const body = solid({ ...stock, points: [...stock.points, ...inner.points], indices }, maxFaces);
  const bounds = thicknessBounds(stock, inner);
  if (bounds.lowerMm < thicknessMm - toleranceMm || bounds.upperMm > thicknessMm + toleranceMm) {
    throw new RangeError("Cannot prove wall thickness");
  }
  return { mesh: body, axis: axis.name, ...bounds };
}
