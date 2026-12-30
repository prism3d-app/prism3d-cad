import { centredOpeningMm } from "./pocket.ts";

// Independent expectations for the 10 × 10 × 4 mm through-bore fixture.
const sides = 64;
const radius = 3.1;
const opening = centredOpeningMm(2 * radius, sides);
const volume = 400 - 4 * sides / 2 * radius ** 2 * Math.sin(2 * Math.PI / sides);
const lengthTolerance = 0.00001;
export const boreCriteria = {
  diameterMm: { expected: opening, tolerance: lengthTolerance },
  volumeMm3: { expected: volume, tolerance: 0.001 },
  maxDeviationMm: { expected: 0, tolerance: lengthTolerance },
} as const;
type Point = [number, number, number];

function readMesh(bytes: Uint8Array) {
  if (bytes.length < 8 || bytes.length > 16384) throw new RangeError("Invalid fixture size");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const vertices = view.getUint32(0, true);
  const faces = view.getUint32(4, true);
  if (!vertices || !faces || 8 + 12 * (vertices + faces) !== bytes.length) {
    throw new RangeError("Invalid fixture counts");
  }
  const points = Array.from({ length: vertices }, (_, i): Point => {
    const p = 8 + 12 * i;
    const xyz: Point = [view.getFloat32(p, true), view.getFloat32(p + 4, true), view.getFloat32(p + 8, true)];
    if (!xyz.every(Number.isFinite)) throw new RangeError(`Non-finite vertex ${i}`);
    return xyz;
  });
  const indices = Array.from({ length: faces * 3 }, (_, i) => {
    const index = view.getUint32(8 + 12 * vertices + 4 * i, true);
    if (index >= vertices) throw new RangeError(`Bad index at triangle ${Math.floor(i / 3)}`);
    return index;
  });
  return { points, indices };
}

function outgoingEdges(vertices: number, indices: number[]) {
  const edges = Array.from({ length: vertices }, () => new Set<number>());
  for (let i = 0; i < indices.length; i++) {
    const from = indices[i]!;
    const to = indices[i % 3 === 2 ? i - 2 : i + 1]!;
    if (edges[from]!.has(to)) throw new RangeError(`Repeated edge ${from} → ${to}`);
    edges[from]!.add(to);
  }
  return edges;
}

// Every oriented edge must have exactly one reverse. Traverse the adjacency
// to reject a detached component even if all its edges are paired.
function checkTopology(vertices: number, indices: number[]) {
  const edges = outgoingEdges(vertices, indices);
  const visited = new Set([0]);
  for (const from of visited) {
    for (const to of edges[from]!) {
      if (!edges[to]!.has(from)) throw new RangeError(`Open edge ${from} → ${to}`);
      visited.add(to);
    }
  }
  if (visited.size !== vertices) throw new RangeError("Disconnected fixture");
  // V - E + F = 0 for a closed block with one through-hole.
  if (vertices !== indices.length / 6) throw new RangeError("Expected one through-hole");
}

function edgeRadius([x, y]: Point, [u, v]: Point) {
  const dx = u - x, dy = v - y;
  const squared = dx * dx + dy * dy;
  const t = squared ? Math.max(0, Math.min(1, -(x * dx + y * dy) / squared)) : 0;
  return Math.hypot(x + t * dx, y + t * dy);
}

// Project each triangle along the bore axis. Checking vertices alone would
// overstate the diameter; a triangle spanning the axis closes it entirely.
function triangleRadius(a: Point, b: Point, c: Point) {
  const cross = (p: Point, q: Point) => p[0] * q[1] - p[1] * q[0];
  const signs = [cross(a, b), cross(b, c), cross(c, a)];
  if (Math.min(...signs) > 0 || Math.max(...signs) < 0) return 0;
  return Math.min(edgeRadius(a, b), edgeRadius(b, c), edgeRadius(c, a));
}

function signedVolume(a: Point, b: Point, c: Point) {
  const [x, y, z] = a;
  const u = b[0] - x, v = b[1] - y, w = b[2] - z;
  const p = c[0] - x, q = c[1] - y, r = c[2] - z;
  const nx = v * r - w * q, ny = w * p - u * r, nz = u * q - v * p;
  if (nx === 0 && ny === 0 && nz === 0) throw new RangeError("Degenerate triangle");
  return (x * nx + y * ny + z * nz) / 6;
}

// Stock faces and the 64 tangent planes of the inscribed polygon. A face
// must lie on one common plane; nearest-vertex checks miss bridging faces.
const planes: ((p: Point) => number)[] = [
  ([x]) => x - 5, ([x]) => x + 5, ([, y]) => y - 5, ([, y]) => y + 5,
  ([, , z]) => z, ([, , z]) => z - 4,
  ...Array.from({ length: sides }, (_, i) => {
    const angle = (2 * i + 1) * Math.PI / sides;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    return ([x, y]: Point) => x * cos + y * sin - opening / 2;
  }),
];

function deviation(a: Point, b: Point, c: Point) {
  let best = Infinity;
  for (const distance of planes) {
    best = Math.min(best, Math.max(Math.abs(distance(a)), Math.abs(distance(b)), Math.abs(distance(c))));
  }
  return best;
}

/** Bounded fixture check only. Throws RangeError for malformed or damaged topology. */
export function inspectBoreFixture(bytes: Uint8Array) {
  const { points, indices } = readMesh(bytes);
  checkTopology(points.length, indices);
  let diameterMm = Infinity, volumeMm3 = 0, maxDeviationMm = 0;
  for (const [x, y, z] of points) {
    maxDeviationMm = Math.max(maxDeviationMm, Math.abs(x) - 5, Math.abs(y) - 5, -z, z - 4);
  }
  for (let i = 0; i < indices.length; i += 3) {
    const a = points[indices[i]!]!, b = points[indices[i + 1]!]!, c = points[indices[i + 2]!]!;
    diameterMm = Math.min(diameterMm, 2 * triangleRadius(a, b, c));
    volumeMm3 += signedVolume(a, b, c);
    maxDeviationMm = Math.max(maxDeviationMm, deviation(a, b, c));
  }
  const failures: string[] = [];
  if (Math.abs(diameterMm - opening) > lengthTolerance) failures.push("opening");
  if (Math.abs(volumeMm3 - volume) > boreCriteria.volumeMm3.tolerance) failures.push("signed-volume");
  if (maxDeviationMm > lengthTolerance) failures.push("surface");
  return { diameterMm, volumeMm3, maxDeviationMm, failures };
}
