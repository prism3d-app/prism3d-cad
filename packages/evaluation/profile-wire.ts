import type { Repair, Source } from "./protocol";
import type { Problem } from "./sketch";
import type { SolidKernel } from "./solid";

export type Point = { x: number; y: number; z: number };
export type Edge = { id: string; start: Point; end: Point };
type Hole = { id: string; center: Point; radius: number };
export type Profile = { edges: Edge[]; hole?: Hole; area: number; axis?: Edge };
const clearance = 0.001;

export function leftDistance({ start: a, end: b }: Edge, p: Point) {
  const x = b.x - a.x, y = b.y - a.y;
  return (x * (p.y - a.y) - y * (p.x - a.x)) / Math.hypot(x, y);
}

// V1 admits only strictly convex CCW wires. Testing *all* other vertices
// against every half-plane excludes crossed stars as well as local folds.
function interior(edge: Edge, edges: Edge[]) {
  if (Math.hypot(edge.end.x - edge.start.x, edge.end.y - edge.start.y) < clearance) return false;
  return edges.every(({ start }) => start === edge.start || start === edge.end || leftDistance(edge, start) >= clearance);
}

function area(edges: Edge[]) {
  const origin = edges[0]!.start;
  return edges.reduce((sum, { start: a, end: b }) =>
    sum + (a.x - origin.x) * (b.y - origin.y) - (a.y - origin.y) * (b.x - origin.x), 0) / 2;
}

function outline(points: Map<number, Point>, lines: Problem["lines"], ids: readonly string[]) {
  const edges: Edge[] = [];
  for (const id of ids) {
    const slots = lines.get(id);
    if (!slots) return id;
    edges.push({ id, start: points.get(slots[0])!, end: points.get(slots[1])! });
  }
  return edges;
}

function ring(inputId: string, lines: Problem["lines"], points: Map<number, Point>, ids: readonly string[]) {
  const edges = outline(points, lines, ids);
  if (typeof edges === "string") return { reason: "missing-reference", inputId, reference: edges } as const;
  if (edges.length < 3 || edges.length !== lines.size) return "unsupported";
  if (new Set(edges.map(edge => edge.start)).size !== edges.length) return "unsupported";
  for (const [i, edge] of edges.entries()) {
    if (edge.end !== edges[(i + 1) % edges.length]!.start || !interior(edge, edges)) {
      return { reason: "invalid-feature", inputId, reference: edge.id } as const;
    }
  }
  return edges;
}

function cutout(inputId: string, circle: string, problem: Problem, xy: Float64Array, edges: Edge[]): Profile | Repair | "unsupported" {
  const round = problem.rounds.get(circle);
  if (!round) return { reason: "missing-reference", inputId, reference: circle };
  if (problem.rounds.size !== 1 || round.shape.length !== 3) return "unsupported";
  const center = { x: xy[round.center]!, y: xy[round.center + 1]!, z: 0 }, radius = xy[round.radius]!;
  if (radius < clearance || edges.some(edge => leftDistance(edge, center) - radius < clearance)) {
    return { reason: "invalid-feature", inputId, reference: circle };
  }
  return { edges, hole: { id: circle, center, radius }, area: area(edges) - Math.PI * radius ** 2 };
}

export function directedLine(binding: Source, problem: Problem, points: Map<number, Point>): Edge | Repair {
  const [id, from, to] = binding.references;
  const selection = { inputId: binding.id, reference: id! };
  const line = problem.lines.get(id!);
  if (!line) return { ...selection, reason: "missing-reference" };
  for (const point of [from!, to!]) {
    if (!problem.slots.has(point)) return { ...selection, reference: point, reason: "missing-reference" };
  }
  if (line[0] !== problem.slots.get(from!) || line[1] !== problem.slots.get(to!)) {
    return { ...selection, reason: "invalid-feature" };
  }
  return { id: id!, start: points.get(line[0])!, end: points.get(line[1])! };
}

function turn(profile: Profile, axis: Edge, binding: Source): Profile | Repair {
  const distances = profile.edges.map(edge => leftDistance(axis, edge.start));
  if (Math.min(...distances) >= clearance || Math.max(...distances) <= -clearance) return { ...profile, axis };
  return { inputId: binding.id, reference: axis.id, reason: "invalid-feature" };
}

function section(source: Source, problem: Problem, xy: Float64Array, circle: string | null,
  points: Map<number, Point>, lines: Problem["lines"]): Profile | Repair | "unsupported" {
  const { id, references } = source;
  const edges = ring(id, lines, points, circle ? references.slice(0, -1) : references);
  if (!Array.isArray(edges)) return edges;
  if (!circle) return problem.rounds.size ? "unsupported" : { edges, area: area(edges) };
  if (references.at(-1) !== circle) return "unsupported";
  return cutout(id, circle, problem, xy, edges);
}

export function sketchPoints(problem: Problem, xy: Float64Array) {
  const points = new Map<number, Point>();
  for (const i of problem.slots.values()) points.set(i, { x: xy[i]!, y: xy[i + 1]!, z: 0 });
  return points;
}

export function wire(source: Source, problem: Problem, xy: Float64Array, circle: string | null, binding: Source) {
  const points = sketchPoints(problem, xy);
  if (!binding.references.length) return section(source, problem, xy, circle, points, problem.lines);
  const axis = directedLine(binding, problem, points);
  if ("reason" in axis) return axis;
  const lines = new Map(problem.lines);
  lines.delete(axis.id);
  const profile = section(source, problem, xy, circle, points, lines);
  return typeof profile === "string" || "reason" in profile ? profile : turn(profile, axis, binding);
}

const near = (a: number, b: number) => Math.abs(a - b) <= 1e-6;

// Verify the unique wall from its two vertical boundaries. A bounding box
// alone cannot distinguish opposite diagonals. Never expose face ordinals.
function verticalAt(k: SolidKernel, edges: number[], p: Point, depth: number) {
  return edges.some(e => {
    const b = k.getBoundingBox(e);
    return near(b.xmin, p.x) && near(b.xmax, p.x) && near(b.ymin, p.y) && near(b.ymax, p.y)
      && near(b.zmin, 0) && near(b.zmax, depth);
  });
}

function circleWall(k: SolidKernel, face: number, { center, radius }: Hole, depth: number) {
  const box = k.getBoundingBox(face);
  return near(box.xmin, center.x - radius) && near(box.xmax, center.x + radius)
    && near(box.ymin, center.y - radius) && near(box.ymax, center.y + radius)
    && near(box.zmin, 0) && near(box.zmax, depth);
}

function cap(k: SolidKernel, face: number, z: number) {
  const b = k.getBoundingBox(face);
  return near(b.zmin, z) && near(b.zmax, z);
}

function faceMatches(k: SolidKernel, faces: number[], profile: Profile, depth: number) {
  const matches = new Map<string, number[]>([
    ["start", faces.filter(f => cap(k, f, 0))], ["end", faces.filter(f => cap(k, f, depth))],
  ]);
  const boundaries = new Map(faces.map(f => [f, k.getSubShapes(f, "edge")]));
  for (const { id, start, end } of profile.edges) {
    matches.set(`side/${id}`, faces.filter(f => verticalAt(k, boundaries.get(f)!, start, depth)
      && verticalAt(k, boundaries.get(f)!, end, depth)));
  }
  const { hole } = profile;
  if (hole) matches.set(`side/${hole.id}`, faces.filter(f => circleWall(k, f, hole, depth)));
  return matches;
}

// Origins are local to this extrusion. Resolve the complete set in a single
// enumeration, never correlate numeric handles across calls or workers.
export function prismFaces(k: SolidKernel, solid: number, profile: Profile, depth: number) {
  const faces = k.getSubShapes(solid, "face");
  const resolved = new Map<string, number>();
  const used = new Set<number>();
  for (const [name, hits] of faceMatches(k, faces, profile, depth)) {
    if (!hits.length) return { name, issue: "missing" } as const;
    if (hits.length !== 1) return { name, issue: "ambiguous" } as const;
    if (used.has(hits[0]!)) return { name, issue: "merged" } as const;
    used.add(hits[0]!);
    resolved.set(name, hits[0]!);
  }
  return faces.length === resolved.size ? resolved : { name: "", issue: "ambiguous" } as const;
}
