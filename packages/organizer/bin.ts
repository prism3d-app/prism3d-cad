import { atHeight, Surface, type Loop } from "./profile";

export interface Bin {
  columns: number;
  rows: number;
  heightUnits: number;
  wallMm: number;
  dividers: boolean;
  lip: boolean;
  magnets: boolean;
}

const pitch = 42, half = pitch / 2, gap = 0.25, corner = 3.75;
const extent = (count: number) => count * pitch - half - gap;
const footHeight = 4.75, floor = 7;
const quadrants = [[1, 1], [-1, 1], [-1, -1], [1, -1]] as const;

/** Three edges per corner between shared side midpoints. */
function foot(x: number, y: number, radius: number, z: number): Loop {
  const loop: Loop = [];
  for (const [u, v] of quadrants) {
    const r = 17 + radius;
    const side = u === v;
    loop.push([x + (side ? u * r : 0), y + (side ? 0 : v * r), z],
      [x + u * (side ? r : 17), y + v * (side ? 17 : r), z],
      [x + u * (side ? 17 : r), y + v * (side ? r : 17), z]);
  }
  return loop;
}

function magnet(surface: Surface, quadrant: Loop, x: number, y: number) {
  const mouth: Loop = Array.from({ length: 12 }, (_, i) => {
    const a = i * Math.PI / 6;
    return [x + 3.25 * Math.cos(a), y + 3.25 * Math.sin(a), 0];
  });
  const end = atHeight(mouth, 2.3);
  surface.rim(quadrant, mouth, true);
  surface.band(end, mouth);
  surface.cap(end, true);
}

function bottom(surface: Surface, bin: Bin, x: number, y: number, base: Loop) {
  quadrants.forEach(([u, v], i) => {
    const patch: Loop = [[x, y, 0], ...base.slice(3 * i, 3 * i + 3), base[(3 * i + 3) % 12]!];
    const outsideX = x === (u < 0 ? 0 : pitch * (bin.columns - 1));
    const outsideY = y === (v < 0 ? 0 : pitch * (bin.rows - 1));
    if (bin.magnets && outsideX && outsideY) magnet(surface, patch, x + 13 * u, y + 13 * v);
    else surface.cap(patch, true);
  });
}

function addFoot(surface: Surface, bin: Bin, i: number, j: number, outline: Loop) {
  const x = i * pitch, y = j * pitch;
  // Inset 0.25 mm per side from the nominal socket profile, including its two ramps.
  const base = foot(x, y, 0.55, 0);
  const ledge = foot(x, y, 1.35, 0.8);
  const neck = atHeight(ledge, 2.6);
  const top = foot(x, y, 3.5, footHeight);
  bottom(surface, bin, x, y, base);
  surface.band(base, ledge);
  surface.band(ledge, neck);
  surface.band(neck, top);
  surface.rim(outline, top, true);
}

function grid(count: number): number[] {
  return Array.from({ length: count + 1 }, (_, i) => i * pitch - half + (i === 0 ? gap : i === count ? -gap : 0));
}

/** The same breakpoints on the base, walls and rim avoid branching edges. */
function perimeter(bin: Bin, xs: number[], ys: number[], z: number) {
  const loop: Loop = [];
  const x = xs[0]!, y = ys[0]!, endX = xs.at(-1)!, endY = ys.at(-1)!;
  const add = (a: number, b: number) => loop.push([a, b, z]);
  const betweenX = xs.slice(1, -1), betweenY = ys.slice(1, -1);
  const chamfer = (a: number, b: number, dx: number, dy: number) => {
    const endColumn = a === gap - half || a === extent(bin.columns);
    const endRow = b === gap - half || b === extent(bin.rows);
    if (!endColumn || !endRow) return add(a, b);
    add(a + dx, b + dy);
    return add(a + dy, b - dx);
  };
  chamfer(x, y, 0, corner);
  betweenX.forEach(a => add(a, y));
  chamfer(endX, y, -corner, 0);
  betweenY.forEach(b => add(endX, b));
  chamfer(endX, endY, 0, -corner);
  betweenX.reverse().forEach(a => add(a, endY));
  chamfer(x, endY, corner, 0);
  betweenY.reverse().forEach(b => add(x, b));
  return loop;
}

function compartment(surface: Surface, bin: Bin, xs: number[], ys: number[]) {
  const wall = bin.wallMm;
  const left = xs[0] === gap - half, right = xs.at(-1) === extent(bin.columns);
  const x = xs[0]! + (left ? wall : wall / 2), endX = xs.at(-1)! - (right ? wall : wall / 2);
  const y = ys[0]! + wall, endY = ys.at(-1)! - wall;
  const height = bin.heightUnits * 7;
  const rimZ = height + Number(bin.lip);
  const opening = (d: number, z: number): Loop => [
    [x + d, y + d, z], [endX - d, y + d, z], [endX - d, endY - d, z], [x + d, endY - d, z],
  ];
  const mouth = opening(Number(bin.lip), rimZ);
  surface.rim(perimeter(bin, xs, ys, rimZ), mouth, false);
  const inner = opening(0, height), bed = atHeight(inner, floor);
  if (bin.lip) surface.band(mouth, inner);
  surface.band(inner, bed);
  surface.cap(bed, false);
}

export function build(bin: Bin) {
  const surface = new Surface();
  const xs = grid(bin.columns), ys = grid(bin.rows);
  for (let i = 0; i < bin.columns; i++) {
    const column = xs.slice(i, i + 2);
    for (let j = 0; j < bin.rows; j++) {
      const cell = perimeter(bin, column, ys.slice(j, j + 2), footHeight);
      addFoot(surface, bin, i, j, cell);
    }
    if (bin.dividers) compartment(surface, bin, column, ys);
  }
  if (!bin.dividers) compartment(surface, bin, xs, ys);
  const outside = perimeter(bin, xs, ys, footHeight);
  surface.band(outside, atHeight(outside, bin.heightUnits * 7 + Number(bin.lip)));
  return surface.pack();
}
