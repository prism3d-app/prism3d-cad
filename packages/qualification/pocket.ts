/**
 * Diameter of the largest centred circular insert that fits in an ideal
 * regular polygon inscribed in a circle of the given diameter (millimetres).
 * This analytical reference does not measure arbitrary meshes or printer fit.
 */
export function centredOpeningMm(diameterMm: number, sides: number): number {
  if (!Number.isFinite(diameterMm) || diameterMm <= 0) {
    throw new RangeError("Expected a finite positive diameter in millimetres");
  }
  if (!Number.isSafeInteger(sides) || sides < 3) {
    throw new RangeError("Expected a polygon with at least three sides");
  }
  return diameterMm * Math.cos(Math.PI / sides);
}
