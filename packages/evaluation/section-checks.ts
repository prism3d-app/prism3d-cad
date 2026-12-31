import type { Point, Profile } from "./profile-wire";
import type { Sections } from "./sections";
import type { SolidKernel } from "./solid";

export interface Curves {
  curveType(edge: number): string;
  curveParameters(edge: number): { first: number; last: number };
  curvePointAtParam(edge: number, parameter: number): Point;
}

export function supportsCurves(k: SolidKernel): k is SolidKernel & Curves {
  return ["curveType", "curveParameters", "curvePointAtParam"].every(key => typeof Reflect.get(k, key) === "function");
}

type Segment = [Point, Point];

export function lineEnds(k: Curves, edge: number): Segment | undefined {
  if (k.curveType(edge) !== "line") return;
  const { first, last } = k.curveParameters(edge);
  return [k.curvePointAtParam(edge, first), k.curvePointAtParam(edge, last)];
}

const near = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) <= 1e-6;

function joins(segment: Segment | undefined, a: Point, b: Point) {
  if (!segment) return false;
  const [p, q] = segment;
  return (near(a, p) && near(b, q)) || (near(b, p) && near(a, q));
}

function boundary(edges: (Segment | undefined)[], loop: Point[]) {
  if (loop.length !== edges.length) return false;
  return loop.every((a, i) => edges.some(edge => joins(edge, a, loop[(i + 1) % loop.length]!)));
}

// Matching the two caps alone cannot detect OCCT choosing a different
// seam. Require both connecting edges of each paired wall as well.
function complete(k: SolidKernel & Curves, solid: number, start: Profile, end: Profile) {
  const faces = k.getSubShapes(solid, "face");
  if (faces.length !== start.edges.length + 2) return false;
  const loops = [start, end].map(p => p.edges.map(e => e.start));
  for (const [i, a] of start.edges.entries()) {
    const b = end.edges[i]!;
    loops.push([a.start, a.end, b.end, b.start]);
  }
  const actual = faces.map(face => k.getSubShapes(face, "edge").map(e => lineEnds(k, e)));
  const used = new Set<number>();
  for (const loop of loops) {
    const hits = actual.flatMap((edges, i) => boundary(edges, loop) ? [i] : []);
    if (hits.length !== 1) return false;
    used.add(hits[0]!);
  }
  return used.size === faces.length;
}

export function makeSections(k: SolidKernel, { start, end, path }: Sections) {
  if (!supportsCurves(k)) return "unsupported";
  const wire = (p: Profile) => k.makeWire(p.edges.map(e => k.makeLineEdge(e.start, e.end)));
  const shape = path
    ? k.pipe(k.makeFace(wire(start)), k.makeWire([k.makeLineEdge(path.start, path.end)]))
    : k.loft([wire(start), wire(end)], true, true);
  const h = Math.abs(end.edges[0]!.start.z - start.edges[0]!.start.z);
  const volume = h * (start.area + Math.sqrt(start.area * end.area) + end.area) / 3;
  if (!(Math.abs(k.getVolume(shape) - volume) <= 0.001)) return "failed";
  return complete(k, shape, start, end) ? shape : "failed";
}
