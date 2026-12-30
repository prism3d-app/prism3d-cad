import { design, dot, roundingMm, scale, sub, triangles, vector, type Mesh, type Point, type Vector } from "./geometry.ts";

export interface Plane {
  readonly origin: Point;
  readonly normal: Point;
}

export interface Segment {
  face: number;
  start: Point;
  end: Point;
}

function crossing(p: Vector, q: Vector, a: bigint, b: bigint): Point {
  const at = (i: number) => Number((a * q[i]! - b * p[i]!) / (a - b)) / scale;
  return [at(0), at(1), at(2)];
}

/** Transverse cuts only. Never silently drop coincident edges, vertices or patches. */
export function sectionMesh(mesh: Mesh, plane: Plane) {
  const origin = vector(plane.origin), normal = vector(plane.normal);
  if (!dot(normal, normal)) throw new RangeError("Zero plane normal");
  const segments: Segment[] = [], ambiguousFaces: number[] = [];
  for (const { corners, edges, face } of triangles(mesh)) {
    const heights = corners.map(p => dot(normal, sub(p, origin)));
    if (heights.includes(0n)) {
      ambiguousFaces.push(face);
      continue;
    }
    const ends: Point[] = [];
    edges.forEach(({ start, end }, i) => {
      const a = heights[i]!, b = heights[(i + 1) % 3]!;
      if (a * b < 0n) ends.push(crossing(start, end, a, b));
    });
    if (!ends.length) continue;
    const start = ends[0]!, end = ends[1]!;
    if (start.every((x, i) => x === end[i])) ambiguousFaces.push(face);
    else segments.push({ face, start, end });
  }
  return {
    ...design, segments, ambiguousFaces, complete: !ambiguousFaces.length,
    errorMm: roundingMm, sourceErrorMm: mesh.errorMm ? null : roundingMm,
  };
}
