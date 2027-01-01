import { dot, roundingMm, sub, triangles, vector, type Mesh, type Point } from "../analysis/geometry.ts";
import { frame, type Axis } from "./seat.ts";

// The intersection of all outward faces' inner half-spaces is a subset of
// the interior of the already checked single shell. A ball strictly inside
// each half-space is a finite positive-volume witness. This sufficient test
// can refuse concave overlap; it never infers containment from unsigned gap.
function containsBall(mesh: Mesh, centre: Point, radiusMm: number) {
  const p = vector(centre), radius = vector([radiusMm, 0, 0])[0];
  return triangles(mesh).every(face => {
    const height = dot(face.normal, sub(p, face.corners[0]!));
    return height < 0n && height * height > radius * radius * dot(face.normal, face.normal);
  });
}

export function certifyOverlap(
  mount: Mesh, foot: Mesh, seam: Axis, centre: Point, radiusMm: number,
  conversionErrorMm: number, unionErrorMm: number,
) {
  const { height } = frame(seam);
  const error = roundingMm + unionErrorMm;
  const mountError = error + conversionErrorMm;
  if (mount.points.some(p => height(p) >= -mountError)) return false;
  return containsBall(foot, centre, radiusMm + error) && containsBall(mount, centre, radiusMm + mountError);
}
