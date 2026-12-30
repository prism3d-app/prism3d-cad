import { deviation } from "../analysis/distance.ts";
import { cross, design, dot, triangles, type Mesh, type Point, type Triangle, type Vector } from "../analysis/geometry.ts";
import { incidence, inspectMesh } from "../analysis/inspect.ts";

export function patch(mesh: Mesh, faces: Triangle[]): Mesh {
  const points: Point[] = [];
  const ids = new Map<number, number>();
  const indices = faces.flatMap(face => face.ids.map(id => {
    if (!ids.has(id)) ids.set(id, points.push(mesh.points[id]!) - 1);
    return ids.get(id)!;
  }));
  return { ...design, errorMm: 0, points, indices };
}

// Require a single manifold disk (plain seat) or annulus (one pocket).
// Even two otherwise identical recesses are not an invitation to rebind.
export function uniqueSeat(mesh: Mesh, pocket: boolean) {
  const report = inspectMesh(mesh);
  if (report.defects.some(d => d.kind !== "open-edge")) return false;
  const euler = mesh.points.length - incidence(triangles(mesh)).edges.size + mesh.indices.length / 3;
  return euler === (pocket ? 0 : 1);
}

function parallel(a: Vector, b: Vector) {
  return dot(a, b) > 0n && cross(a, b).every(x => x === 0n);
}

// Cancel only internal coplanar edges. Each remaining directed edge and
// outward normal identifies one boundary segment of an oriented planar
// region. Matching those boundaries proves equality despite retriangulation.
function outlines(mesh: Mesh) {
  const faces = triangles(mesh);
  const lines = new Map<string, Vector>();
  for (const { edge: [a, b], faces: [i, j] } of incidence(faces).edges.values()) {
    const first = faces[i!]!.normal;
    const other = j === undefined ? null : faces[j]!.normal;
    if (other && parallel(first, other)) continue;
    lines.set(`${mesh.points[a]}:${mesh.points[b]}`, first);
    if (other) lines.set(`${mesh.points[b]}:${mesh.points[a]}`, other);
  }
  return lines;
}

export function displacement(reference: Mesh, candidate: Mesh) {
  const a = outlines(reference), b = outlines(candidate);
  if (a.size === b.size && [...a].every(([edge, n]) => b.has(edge) && parallel(n, b.get(edge)!))) {
    return { lowerMm: 0, upperMm: 0 };
  }
  const forward = deviation(reference, candidate), reverse = deviation(candidate, reference);
  return {
    lowerMm: Math.max(forward.lowerMm, reverse.lowerMm),
    upperMm: Math.max(forward.upperMm, reverse.upperMm),
  };
}
