import {
  design, dot, roundingMm, scale, sub, triangles, vector, type Mesh, type Point, type Triangle, type Vector,
} from "./geometry.ts";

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

export function planeVectors(plane: Plane) {
  const origin = vector(plane.origin), normal = vector(plane.normal);
  if (!dot(normal, normal)) throw new RangeError("Zero plane normal");
  return { origin, normal };
}

type Cut = ReturnType<typeof planeVectors>;

// A null intersection denotes an ambiguous face, not a missed plane.
function intersect({ corners, edges, face }: Triangle, { origin, normal }: Cut): Segment | null | undefined {
  const heights = corners.map(p => dot(normal, sub(p, origin)));
  if (heights.includes(0n)) return null;
  const ends: Point[] = [];
  edges.forEach(({ start, end }, i) => {
    const a = heights[i]!, b = heights[(i + 1) % 3]!;
    if (a * b < 0n) ends.push(crossing(start, end, a, b));
  });
  if (!ends.length) return;
  const start = ends[0]!, end = ends[1]!;
  return start.every((x, i) => x === end[i]) ? null : { face, start, end };
}

export function sectionFaces(
  faces: readonly Triangle[], errorMm: number, plane: Cut,
  reserve?: (key: "segments" | "ambiguousFaces") => void,
) {
  const segments: Segment[] = [], ambiguousFaces: number[] = [];
  for (const face of faces) {
    const hit = intersect(face, plane);
    if (hit === undefined) continue;
    if (hit === null) {
      reserve?.("ambiguousFaces");
      ambiguousFaces.push(face.face);
    } else {
      reserve?.("segments");
      segments.push(hit);
    }
  }
  return {
    ...design, segments, ambiguousFaces, complete: !ambiguousFaces.length,
    errorMm: roundingMm, sourceErrorMm: errorMm ? null : roundingMm,
  };
}

/** Transverse cuts only. Never silently drop coincident edges, vertices or patches. */
export function sectionMesh(mesh: Mesh, plane: Plane) {
  const cut = planeVectors(plane);
  return sectionFaces(triangles(mesh), mesh.errorMm, cut);
}
