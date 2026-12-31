import type { Point } from "../analysis/index.ts";
import type { Arc, Patch } from "./patches.ts";

type Column = { x: number; y: number; angle: number };
const halfPi = Math.PI / 2;
const turn = 4 * halfPi;
const xy = ([x, y]: Point) => `${x},${y}`;
const gap = (p: Column, x: number, y: number) => Math.hypot(p.x - x, p.y - y);

function angleAt({ x, y, quarter }: Arc, [a, b]: Point) {
  const angle = Math.atan2(b - y, a - x);
  if (quarter === null) return angle;
  // Unwrap around the midpoint, including small signed endpoint roundoff.
  const middle = (quarter + 0.5) * halfPi;
  return middle + Math.atan2(Math.sin(angle - middle), Math.cos(angle - middle));
}

function columns(points: Point[], { bounds: b, arc }: Patch) {
  const distinct = new Map<string, Column>();
  for (const p of points) {
    if (p[2] !== Math.fround(b.zmin) && p[2] !== Math.fround(b.zmax)) return;
    const [x, y] = p;
    distinct.set(xy(p), { x, y, angle: arc ? angleAt(arc, p) : x + y });
  }
  return [...distinct.values()].sort((a, b) => a.angle - b.angle);
}

function panelIndex(ids: number[], count: number, full: boolean) {
  if (new Set(ids).size !== 2) return;
  const a = Math.min(...ids), b = Math.max(...ids);
  if (full && a === 0 && b === count - 1) return b;
  return b === a + 1 ? a : undefined;
}

// Require exactly two triangles using all four corners of each vertical
// panel. Global embedded-shell inspection checks diagonals and orientation.
function covered(points: Point[], ordered: Column[], full: boolean) {
  const count = ordered.length - Number(!full);
  if (!count || points.length !== 6 * count) return false;
  const slots = new Map(ordered.map(({ x, y }, i) => [`${x},${y}`, i]));
  const panels = Array.from({ length: count }, () => new Set<string>());
  for (let i = 0; i < points.length; i += 3) {
    const trio = points.slice(i, i + 3);
    const index = panelIndex(trio.map(p => slots.get(xy(p))!), count, full);
    if (index === undefined) return false;
    for (const p of trio) panels[index]!.add(String(p));
  }
  return panels.every(panel => panel.size === 4);
}

function cylinder(arc: Arc, ordered: Column[]) {
  const { x, y, radius, quarter } = arc;
  const angles = ordered.map(p => p.angle);
  if (quarter !== null) {
    angles[0] = quarter * halfPi;
    angles[angles.length - 1] = (quarter + 1) * halfPi;
  }
  let deviation = 0, maxGap = 0;
  for (const [i, p] of ordered.entries()) {
    const a = angles[i]!;
    deviation = Math.max(deviation, gap(p, x + radius * Math.cos(a), y + radius * Math.sin(a)));
    if (i === 0 && quarter !== null) continue;
    const delta = i ? a - angles[i - 1]! : a + turn - angles.at(-1)!;
    if (!(delta > 0 && delta <= halfPi)) return;
    maxGap = Math.max(maxGap, delta);
  }
  // Every point of the chord and every point of the corresponding arc
  // have a partner along a radius. Extrusion preserves that bound.
  const sagMm = radius * (1 - Math.cos(maxGap / 2));
  return { sagMm, deviation };
}

function wall(patch: Patch, points: Point[]) {
  const ordered = columns(points, patch);
  if (!ordered || ordered.length < 2 || !covered(points, ordered, patch.arc?.quarter === null)) return;
  if (patch.arc) return cylinder(patch.arc, ordered);
  const { xmin, ymin, xmax, ymax } = patch.bounds;
  if (ordered.length !== 2) return;
  return { sagMm: 0, deviation: Math.max(gap(ordered[0]!, xmin, ymin), gap(ordered[1]!, xmax, ymax)) };
}

export type Span = { name: string; firstTriangle: number; triangles: number };
export type Group = { patch: Patch; points: Point[]; span: Span };

function cap({ patch, points }: Group, rims: Set<string>) {
  const z = Math.fround(patch.bounds.zmin);
  if (!points.every(p => p[2] === z && rims.has(String(p)))) return false;
  const sign = patch.name === "bottom" ? -1 : 1;
  for (let i = 0; i < points.length; i += 3) {
    const a = points[i]!, b = points[i + 1]!, c = points[i + 2]!;
    const area = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
    if (!(area * sign > 0)) return false;
  }
  return true;
}

export function measureStrips(groups: Group[]) {
  const rims = new Set<string>();
  const caps: Group[] = [];
  let chordMm = 0, endpointMm = 0;
  for (const group of groups) {
    const { patch, points } = group;
    const { zmin, zmax } = patch.bounds;
    if (zmin === zmax) {
      caps.push(group);
      continue;
    }
    const result = wall(patch, points);
    if (!result) return;
    const dz = Math.max(Math.abs(Math.fround(zmin) - zmin), Math.abs(Math.fround(zmax) - zmax));
    endpointMm = Math.max(endpointMm, Math.hypot(dz, result.deviation));
    chordMm = Math.max(chordMm, result.sagMm);
    for (const p of points) rims.add(String(p));
  }
  if (endpointMm > 0.00001 || !caps.every(group => cap(group, rims))) return;
  return { chordMm, endpointMm };
}
