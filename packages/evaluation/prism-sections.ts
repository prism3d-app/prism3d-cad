import { leftDistance, type Edge, type Point, type Profile } from "./profile-wire";

type Line = { nx: number; ny: number; offset: number };
type Ring = Point[];

function support({ start, end }: Edge, distance: number): Line {
  const x = end.x - start.x, y = end.y - start.y;
  const length = Math.hypot(x, y);
  return { nx: -y / length, ny: x / length, offset: distance };
}

// Both unshifted supports pass through this authored corner. Solve in
// corner-local coordinates to avoid subtracting translated plane constants.
function moved(corner: Point, a: Line, b: Line, z: number): Point | undefined {
  const det = a.nx * b.ny - a.ny * b.nx;
  if (!(det > 1e-6)) return;
  const x = corner.x + (a.offset * b.ny - a.ny * b.offset) / det;
  const y = corner.y + (a.nx * b.offset - a.offset * b.nx) / det;
  return { x, y, z };
}

function retained(edge: Edge, i: number, ring: Ring, offset: number) {
  const next = (i + 1) % ring.length;
  const p = ring[i]!, q = ring[next]!;
  if (Math.hypot(p.x - q.x, p.y - q.y) < 0.001) return false;
  return ring.every((v, j) => {
    const distance = leftDistance(edge, v) - offset;
    return j === i || j === next ? Math.abs(distance) < 1e-7 : distance >= 0.001;
  });
}

/** Require the original cyclic adjacency, including each short clipped wall.
 * Distances to each support vary linearly between two accepted sections. */
function section({ edges }: Profile, z: number, distance: number, selected?: Edge) {
  const lines = edges.map(e => support(e, !selected || e === selected ? distance : 0));
  const ring: Ring = [];
  for (const [i, edge] of edges.entries()) {
    const p = moved(edge.start, lines.at(i - 1)!, lines[i]!, z);
    if (!p) return;
    ring.push(p);
  }
  return edges.every((edge, i) => retained(edge, i, ring, lines[i]!.offset)) ? ring : undefined;
}

function area(ring: Ring) {
  const origin = ring[0]!;
  return ring.reduce((sum, p, i) => {
    const q = ring[(i + 1) % ring.length]!;
    return sum + (p.x - origin.x) * (q.y - origin.y) - (q.x - origin.x) * (p.y - origin.y);
  }, 0) / 2;
}

function walls(a: Ring, b: Ring) {
  return a.map((p, i) => {
    const j = (i + 1) % a.length;
    return [p, a[j]!, b[j]!, b[i]!];
  });
}

const atHeight = (ring: Ring, z: number) => ring.map(p => ({ ...p, z }));

export function shellSections(profile: Profile, depth: number, start: boolean, thickness: number) {
  if (depth - thickness < 0.001) return;
  const opening = start ? 0 : depth, outerZ = start ? depth : 0;
  const outer = atHeight(profile.edges.map(e => e.start), opening);
  const rim = section(profile, opening, thickness);
  if (!rim) return;
  const base = atHeight(outer, outerZ), floor = atHeight(rim, start ? depth - thickness : thickness);
  return {
    faces: [base, [...outer, ...rim], floor, ...walls(outer, base), ...walls(rim, floor)],
    volume: profile.area * depth - area(rim) * (depth - thickness),
  };
}

export function draftSections(profile: Profile, depth: number, start: boolean, edge: Edge, radians: number) {
  const distance = depth * Math.tan(radians);
  if (Math.abs(distance) < 0.001) return;
  const neutral = atHeight(profile.edges.map(e => e.start), start ? 0 : depth);
  const far = section(profile, start ? depth : 0, distance, edge);
  const middle = section(profile, depth / 2, distance / 2, edge);
  if (!far || !middle) return;
  // The intersections move linearly; section area is at most quadratic.
  const volume = depth * (profile.area + 4 * area(middle) + area(far)) / 6;
  return { faces: [neutral, far, ...walls(neutral, far)], volume };
}

type Expected = NonNullable<ReturnType<typeof shellSections>>;

export interface SectionReader {
  getSubShapes(shape: number, type: "vertex" | "face"): number[];
  vertexPosition(vertex: number): Point;
  surfaceType(face: number): string;
  getVolume(shape: number): number;
}

function sameCorners(actual: Point[], expected: Point[]) {
  const near = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 1e-6;
  return actual.length === expected.length && expected.every(p => actual.filter(q => near(p, q)).length === 1);
}

/** Match complete trimmed faces, not just their infinite support planes.
 * A wrong opening can have indistinguishable volume and outer bounds. */
export function matchesSections(k: SectionReader, shape: number, expected: Expected) {
  if (!(Math.abs(k.getVolume(shape) - expected.volume) <= 0.001)) return false;
  const faces = k.getSubShapes(shape, "face");
  if (faces.length !== expected.faces.length) return false;
  const seen = new Set<Ring>();
  for (const face of faces) {
    if (k.surfaceType(face) !== "plane") return false;
    const points = k.getSubShapes(face, "vertex").map(v => k.vertexPosition(v));
    const matches = expected.faces.filter(ring => sameCorners(points, ring));
    if (matches.length !== 1) return false;
    seen.add(matches[0]!);
  }
  return seen.size === faces.length;
}
