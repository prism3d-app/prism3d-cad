import { leftDistance, prismFaces, type Point } from "./profile-wire";
import type { PrismPick } from "./prism-selection";
import type { Recipe, Repair } from "./protocol";
import type { SolidKernel } from "./solid";

interface EdgeKernel {
  sharedEdges(a: number, b: number): number[];
  curveType(edge: number): string;
  curveParameters(edge: number): { first: number; last: number };
  curvePointAtParam(edge: number, parameter: number): Point;
}

function supportsEdges(k: SolidKernel): k is SolidKernel & EdgeKernel {
  return ["sharedEdges", "curveType", "curveParameters", "curvePointAtParam"]
    .every(key => typeof Reflect.get(k, key) === "function");
}

const epsilon = 1e-6;

function interval(k: EdgeKernel, handle: number, pick: PrismPick) {
  if (k.curveType(handle) !== "line") return;
  const { first, last } = k.curveParameters(handle);
  const { edge, cap, depth } = pick;
  const z = cap === "end" ? depth : 0;
  const points = [first, last].map(t => k.curvePointAtParam(handle, t));
  if (!points.every(p => Math.abs(p.z - z) <= epsilon && Math.abs(leftDistance(edge, p)) <= epsilon)) return;
  const { start, end } = edge;
  const x = end.x - start.x, y = end.y - start.y;
  const values = points.map(p => ((p.x - start.x) * x + (p.y - start.y) * y) / Math.hypot(x, y));
  return { lo: Math.min(...values), hi: Math.max(...values) };
}

function partition(spans: { lo: number; hi: number }[], length: number) {
  let end = 0;
  for (const span of spans.sort((a, b) => a.lo - b.lo)) {
    if (Math.abs(span.lo - end) > epsilon || !(span.hi > span.lo + epsilon)) return false;
    end = span.hi;
  }
  return Math.abs(length - end) <= epsilon;
}

// Only a complete partition of this exact straight segment proves a split.
// Multiple coincident or overlapping candidates are merely ambiguous.
function shared(k: EdgeKernel, handles: number[], pick: PrismPick) {
  if (!handles.length) return "missing-reference";
  const spans = [];
  for (const handle of handles) {
    const span = interval(k, handle, pick);
    if (!span) return "ambiguous-reference";
    spans.push(span);
  }
  const { start: a, end: b } = pick.edge;
  if (!partition(spans, Math.hypot(b.x - a.x, b.y - a.y))) return "ambiguous-reference";
  return handles.length === 1 ? handles[0]! : "split-reference";
}

type Located = { edge: number; selectedWall: number } | Repair | "unsupported" | "failed";

function unresolved(pick: PrismPick, faces: { name: string; issue: string }): Repair | "failed" {
  const { cap, wall, reference, inputId } = pick;
  if (faces.name !== cap && faces.name !== wall && faces.issue !== "merged") return "failed";
  const reason = faces.issue === "missing" ? "missing-reference" : "ambiguous-reference";
  return { inputId, reference: faces.name === cap ? `${pick.producer}/${cap}` : reference, reason };
}

export function locateEdge(k: SolidKernel, stock: number, pick: PrismPick): Located {
  if (!supportsEdges(k)) return "unsupported";
  const { inputId, reference, cap, wall } = pick;
  const faces = prismFaces(k, stock, pick.profile, pick.depth);
  if (!(faces instanceof Map)) return unresolved(pick, faces);
  const selectedWall = faces.get(wall)!;
  const edge = shared(k, k.sharedEdges(faces.get(cap)!, selectedWall), pick);
  return typeof edge === "number" ? { edge, selectedWall } : { inputId, reference, reason: edge };
}

function clearance({ profile, edge, depth }: PrismPick) {
  const other = profile.edges.map(e => e.start).filter(p => p !== edge.start && p !== edge.end);
  return Math.min(depth, ...other.map(p => leftDistance(edge, p)));
}

export function finishEdge(k: SolidKernel, stock: number, pick: PrismPick, recipe: Recipe) {
  const handles = locateEdge(k, stock, pick);
  if (typeof handles === "string" || "reason" in handles) return handles;
  const size = recipe.parameters["radiusMm"] ?? recipe.parameters["distanceMm"]!;
  const { inputId, reference } = pick;
  if (clearance(pick) - size < 0.001) return { inputId, reference, reason: "invalid-feature" } as const;
  const result = recipe.operation === "solid.fillet-profile"
    ? k.fillet(stock, [handles.edge], size) : k.chamfer(stock, [handles.edge], size);
  return k.getVolume(result) < k.getVolume(stock) ? result : "failed";
}
