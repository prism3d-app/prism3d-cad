import { clearance } from "../analysis/distance.ts";
import {
  cross, design, dot, encodeMesh, maxMeshBytes, roundingMm, sub, triangles, vector,
  type Mesh, type Point, type Triangle, type Vector,
} from "../analysis/geometry.ts";
import { inspectMesh } from "../analysis/inspect.ts";
import { readMesh } from "../qualification/mesh.ts";
import { boundary, frame, type Axis } from "./seat.ts";
import type { MiniatureRecipe } from "./miniature.ts";

// The named datum must lie strictly inside every rim half-plane. Check
// again on the stored inner loop: a folded or closed lip isn't a drain.
function surrounds(a: Point, b: Point, axis: Axis) {
  const o = vector(axis.origin);
  return dot(cross(sub(vector(a), o), sub(vector(b), o)), vector(axis.direction)) > 0n;
}

function removeCap(mesh: Mesh, faces: Triangle[], heights: number[]) {
  const cap: number[] = [], retained: number[] = [], points: Point[] = [], indices: number[] = [];
  const mapped = new Map<number, number>();
  for (const { ids, face } of faces) {
    if (ids.every(i => heights[i] === 0)) {
      cap.push(face);
      continue;
    }
    retained.push(face);
    for (const i of ids) {
      if (!mapped.has(i)) mapped.set(i, points.push(mesh.points[i]!) - 1);
      indices.push(mapped.get(i)!);
    }
  }
  const stock = { ...design, errorMm: 0, points, indices };
  return { stock, mapped, cap, retained };
}

function open(mesh: Mesh, faces: Triangle[], { axis, openingFace }: MiniatureRecipe) {
  const heights = mesh.points.map(frame(axis).height);
  if (heights.some(h => h > 0)) return;
  const { stock, mapped, cap, retained } = removeCap(mesh, faces, heights);
  if (!cap.includes(openingFace)) return;
  let loop: number[];
  try { loop = boundary(stock); }
  catch (error) {
    if (error instanceof RangeError) return;
    throw error;
  }
  const rim = new Set(loop);
  // No isolated touching vertices, additional mouths or ambiguous coplanar folds.
  for (const [i, j] of mapped) if ((heights[i] === 0) !== rim.has(j)) return;
  const { points } = stock;
  if (!loop.every((a, i) => surrounds(points[a]!, points[loop[(i + 1) % loop.length]!]!, axis))) return;
  return { stock, cap, retained, loop, rim };
}

type Opening = NonNullable<ReturnType<typeof open>>;

// Sum exact area vectors before normalizing; directions propose a
// candidate, never evidence of a gap. The rim slides in the cap plane.
function inset(opening: Opening, faces: Triangle[], { axis, thicknessMm }: MiniatureRecipe) {
  const { stock, rim } = opening;
  const axial = axis.direction.findIndex(x => x !== 0);
  const normals = stock.points.map((): Vector => [0n, 0n, 0n]);
  for (const { ids, normal } of faces) {
    for (const i of ids) {
      const n = normals[i]!;
      n[0] += normal[0];
      n[1] += normal[1];
      n[2] += normal[2];
    }
  }
  return stock.points.map((p, i): Point => {
    const n = normals[i]!;
    if (rim.has(i)) n[axial] = 0n;
    const length = Math.hypot(...n.map(Number));
    if (!length) return p; // located by the strict inward check below
    const at = (k: number) => p[k]! - thicknessMm * (Number(n[k]!) / length);
    return [at(0), at(1), at(2)];
  });
}

function bridge({ stock, retained, loop }: Opening, faces: Triangle[], inner: Point[]) {
  const n = stock.points.length;
  const indices = [...stock.indices], lip: number[] = [];
  const next = new Map(loop.map((a, i) => [a, loop[(i + 1) % loop.length]!]));
  const adjacent = new Map<number, number>();
  for (const { ids, face } of faces) {
    indices.push(n + ids[0]!, n + ids[2]!, n + ids[1]!);
    ids.forEach((a, j) => {
      const b = ids[(j + 1) % 3]!;
      if (next.get(b) === a) adjacent.set(a, retained[face]!);
    });
  }
  loop.forEach((a, i) => {
    const b = loop[(i + 1) % loop.length]!;
    indices.push(a, b, n + b, a, n + b, n + a);
    lip.push(adjacent.get(b)!, adjacent.get(b)!);
  });
  const bytes = encodeMesh([...stock.points, ...inner], indices);
  const mesh = { ...design, errorMm: 0, ...readMesh(bytes, maxMeshBytes) };
  return { bytes, mesh, lip };
}

function normal([a, b, c]: Vector[]) {
  return cross(sub(b!, a!), sub(c!, a!));
}

function collapsed(face: Triangle, inner: Point[]) {
  const moved = face.ids.map(i => vector(inner[i]!));
  return dot(normal(moved), face.normal) <= 0n
    || moved.some((p, i) => dot(sub(p, face.corners[i]!), face.normal) >= 0n);
}

function checkLip(mesh: Mesh, first: number, axis: Axis) {
  const outward = vector(axis.direction);
  for (let j = 3 * first; j < mesh.indices.length; j += 3) {
    const points = mesh.indices.slice(j, j + 3).map(i => vector(mesh.points[i]!));
    if (dot(normal(points), outward) <= 0n) return j / 3;
  }
  return;
}

function firstCollapse(body: ReturnType<typeof bridge>, opening: Opening, faces: Triangle[], axis: Axis) {
  const { mesh, lip } = body;
  const { stock, retained, loop, rim } = opening;
  const inner = mesh.points.slice(stock.points.length);
  const height = frame(axis).height;
  for (const face of faces) {
    const escaped = face.ids.some(i => !rim.has(i) && height(inner[i]!) >= 0);
    if (escaped || collapsed(face, inner)) return retained[face.face]!;
  }
  for (const [i, a] of loop.entries()) {
    const b = loop[(i + 1) % loop.length]!;
    if (height(inner[a]!) !== 0 || !surrounds(inner[a]!, inner[b]!, axis)) return lip[2 * i]!;
  }
  const bad = checkLip(mesh, 2 * faces.length, axis);
  return bad === undefined ? undefined : lip[bad - 2 * faces.length]!;
}

function checkShell(body: ReturnType<typeof bridge>, opening: Opening, faces: Triangle[], axis: Axis) {
  const bad = firstCollapse(body, opening, faces, axis);
  if (bad !== undefined) return { ok: false, reason: "collapse", faces: [bad] } as const;
  const { mesh, lip } = body;
  const { retained } = opening;
  const source = [...retained, ...retained, ...lip];
  const report = inspectMesh(mesh);
  const hit = report.defects.find(d => d.kind === "self-intersection");
  if (hit) return { ok: false, reason: "contact", faces: hit.faces.map(i => source[i]!) } as const;
  if (report.volumeMm3 === null) return { ok: false, reason: "invalid-mesh" } as const;
  return;
}

function measure(mesh: Mesh, { stock, retained }: Opening, faces: Triangle[]) {
  const n = stock.points.length;
  const outer = { ...stock, points: mesh.points.slice(0, n) };
  const inner = { ...stock, points: mesh.points.slice(n) };
  const gap = clearance(outer, inner);
  let upperMm = 0, upperFace = 0, exteriorDeviationMm = 0;
  // Each displacement field is affine over each triangle. Convexity of
  // length bounds the full corresponding surfaces by the worst corner.
  for (const { ids, face } of faces) {
    for (const i of ids) {
      const p = outer.points[i]!, q = inner.points[i]!, original = stock.points[i]!;
      const span = Math.hypot(...p.map((x, k) => x - q[k]!)) + roundingMm;
      if (span > upperMm) {
        upperMm = span;
        upperFace = retained[face]!;
      }
      exteriorDeviationMm = Math.max(exteriorDeviationMm, Math.hypot(...p.map((x, k) => x - original[k]!)));
    }
  }
  const wall = {
    lowerMm: gap.distanceMm - gap.errorMm, upperMm,
    outerFace: retained[gap.faceA]!, innerFace: retained[gap.faceB]!, upperFace,
  };
  return { wall, exteriorDeviationMm };
}

export type WallBounds = ReturnType<typeof measure>["wall"];

export function buildShell(mesh: Mesh, sourceFaces: Triangle[], recipe: MiniatureRecipe) {
  const opening = open(mesh, sourceFaces, recipe);
  if (!opening) return { ok: false, reason: "unsupported-opening", faces: [recipe.openingFace] } as const;
  const { stock, retained, cap } = opening;
  const faces = triangles(stock);
  const body = bridge(opening, faces, inset(opening, faces, recipe));
  const defect = checkShell(body, opening, faces, recipe.axis);
  if (defect) return defect;
  const { wall, exteriorDeviationMm } = measure(body.mesh, opening, faces);
  if (exteriorDeviationMm !== 0) return { ok: false, reason: "invalid-mesh" } as const;
  const { thicknessMm, toleranceMm } = recipe;
  // Round the requested interval inward as well as expanding the measured one.
  const guard = Number.EPSILON * (thicknessMm + toleranceMm);
  const low = wall.lowerMm < thicknessMm - toleranceMm + guard;
  if (low || wall.upperMm > thicknessMm + toleranceMm - guard) {
    const locations = low ? [wall.outerFace, wall.innerFace] : [wall.upperFace];
    return { ok: false, reason: "wall", faces: locations, wall } as const;
  }
  const lineage = { cap, retained, lip: body.lip };
  return { ok: true, bytes: body.bytes, wall, exteriorDeviationMm, lineage } as const;
}
