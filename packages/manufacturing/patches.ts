import type { SolidKernel } from "../evaluation/solid.ts";
import type { Recipe } from "../evaluation/protocol.ts";

type Bounds = ReturnType<SolidKernel["getBoundingBox"]>;
type Vec = { x: number; y: number; z: number };
type Surface = { kind: string; location?: Vec; axis?: Vec; radius?: number; normal?: Vec };

export interface TessellationKernel extends Pick<SolidKernel,
  "fromBREPBinary" | "isSolid" | "isValid" | "getBoundingBox" | "getVolume" | "getSubShapes"> {
  getSurfaceArea(face: number): number;
  hasTriangulation(shape: number): boolean;
  surfaceData(face: number): Surface;
  curveData(edge: number): { kind: string; first: number; last: number; radius?: number; center?: Vec; axis?: Vec };
  meshShape(solid: number, options: { linearDeflection: number; angularDeflection: number; relative: false }): {
    positions: Float32Array;
    indices: Uint32Array;
    faceGroups?: Int32Array;
    faceGroupsIndexed?: Int32Array;
  };
}

export type Arc = { x: number; y: number; radius: number; quarter: number | null };
export type Patch = { name: string; bounds: Bounds; area: number; lines: number; circles: number; arc?: Arc };

function bounds(xmin: number, ymin: number, zmin: number, xmax: number, ymax: number, zmax: number) {
  return { xmin, ymin, zmin, xmax, ymax, zmax };
}

function round(outer: number, inner: number, height: number, floor: number) {
  const disk = (r: number) => Math.PI * r ** 2;
  const ring = disk(outer) - disk(inner);
  const cap = (name: string, z: number, r: number, annular: boolean): Patch => ({
    name, bounds: bounds(-r, -r, z, r, r, z), area: annular ? ring : disk(r), lines: 0, circles: annular ? 2 : 1,
  });
  const wall = (name: string, r: number, z: number): Patch => ({
    name, bounds: bounds(-r, -r, z, r, r, height), area: 2 * Math.PI * r * (height - z),
    lines: 1, circles: 2, arc: { x: 0, y: 0, radius: r, quarter: null },
  });
  const patches = [cap("top", height, outer, true), cap("bottom", 0, outer, !floor),
    wall("outside", outer, 0), wall("inside", inner, floor)];
  if (floor) patches.push(cap("floor", floor, inner, false));
  return { volume: ring * height + disk(inner) * floor, patches };
}

function fillets(length: number, width: number, height: number, radius: number): Patch[] {
  return ["back-right", "back-left", "front-left", "front-right"].map((name, quarter) => {
    const right = quarter === 0 || quarter === 3, back = quarter < 2;
    const x = right ? length - radius : radius, y = back ? width - radius : radius;
    return {
      name, lines: 2, circles: 2, area: Math.PI * radius * height / 2, arc: { x, y, radius, quarter },
      bounds: bounds(right ? x : 0, back ? y : 0, 0, right ? length : x, back ? width : y, height),
    };
  });
}

function mount(length: number, width: number, height: number, r: number) {
  const area = length * width - (4 - Math.PI) * r ** 2;
  const cap = (name: string, z: number): Patch => ({
    name, bounds: bounds(0, 0, z, length, width, z), area, lines: 4, circles: r ? 4 : 0,
  });
  const side = (name: string, b: Bounds): Patch => ({
    name, bounds: b, area: height * (b.xmax - b.xmin + b.ymax - b.ymin), lines: 4, circles: 0,
  });
  const patches = [cap("bottom", 0), cap("top", height),
    side("front", bounds(r, 0, 0, length - r, 0, height)),
    side("back", bounds(r, width, 0, length - r, width, height)),
    side("left", bounds(0, r, 0, 0, width - r, height)),
    side("right", bounds(length, r, 0, length, width - r, height))];
  if (r) patches.push(...fillets(length, width, height, r));
  return { volume: area * height, patches };
}

function length(v: number | undefined): v is number {
  return v !== undefined && v >= 1 && v <= 100;
}

function circularRequest(p: Recipe["parameters"], height: number, d: number) {
  const { outerMm: outer, innerMm: inner, floorMm: floor } = p;
  if (!length(outer) || !length(inner) || !(floor === 0 || length(floor))) return;
  if (outer - inner < 1 || height - floor < 1 || outer > 1000 * d) return;
  return round(outer, inner, height, floor);
}

function rectangularRequest(p: Recipe["parameters"], height: number, d: number) {
  const { lengthMm: l, widthMm: w, filletMm: r } = p;
  if (!length(l) || !length(w) || !(r === 0 || length(r))) return;
  if (Math.min(l, w) - 2 * r < 1 || r > 1000 * d) return;
  return mount(l, w, height, r);
}

/** Restrict the native mesher to small, known trims before requesting any triangulation. */
export function expectedSolid(p: Recipe["parameters"]) {
  const { heightMm: h, deflectionMm: d } = p;
  if (Object.keys(p).length !== 5 || !length(h) || d === undefined || d < 0.005 || d > 1) return;
  return "outerMm" in p ? circularRequest(p, h, d) : rectangularRequest(p, h, d);
}

const near = (a: number, b: number) => Math.abs(a - b) <= 1e-7;

function sameCylinder(arc: Arc, axis?: Vec, center?: Vec, radius?: number) {
  if (!axis || !center || radius === undefined) return false;
  if (Math.hypot(axis.x, axis.y) !== 0 || Math.abs(axis.z) !== 1) return false;
  return near(radius, arc.radius) && near(center.x, arc.x) && near(center.y, arc.y);
}

function surfaceMatches(data: Surface, { arc, bounds: b }: Patch) {
  if (!arc) {
    const axis = b.zmin === b.zmax ? "z" : b.xmin === b.xmax ? "x" : "y";
    return data.kind === "plane" && data.normal && Math.abs(data.normal[axis]) === 1;
  }
  return data.kind === "cylinder" && sameCylinder(arc, data.axis, data.location, data.radius);
}

const sameFootprint = (a: Bounds, b: Bounds) => near(a.xmin, b.xmin) && near(a.xmax, b.xmax)
  && near(a.ymin, b.ymin) && near(a.ymax, b.ymax);

function circleTrim(k: TessellationKernel, edge: number, patch: Patch) {
  const { arc, bounds: b } = patch;
  const { first, last, center, radius, axis } = k.curveData(edge);
  if (!arc || !sameCylinder(arc, axis, center, radius)) return false;
  const expectedAngle = arc.quarter === null ? 2 * Math.PI : Math.PI / 2;
  return near(arc.radius * (last - first), arc.radius * expectedAngle) && sameFootprint(k.getBoundingBox(edge), b);
}

function trims(k: TessellationKernel, face: number, patch: Patch) {
  const edges = k.getSubShapes(face, "edge");
  if (edges.length !== patch.lines + patch.circles) return false;
  const circles = edges.filter(e => k.curveData(e).kind === "circle");
  if (circles.length !== patch.circles || edges.filter(e => k.curveData(e).kind === "line").length !== patch.lines) return false;
  if (!patch.arc) return true;
  const { zmin, zmax } = patch.bounds;
  return circles.every(e => circleTrim(k, e, patch)) && [zmin, zmax].every(z =>
    circles.some(e => near(k.getBoundingBox(e).zmin, z) && near(k.getBoundingBox(e).zmax, z)));
}

function match(k: TessellationKernel, face: number, expected: Patch[]) {
  const box = k.getBoundingBox(face);
  const matches = expected.filter(({ bounds: b }) =>
    sameFootprint(box, b) && near(box.zmin, b.zmin) && near(box.zmax, b.zmax));
  const patch = matches[0];
  if (matches.length !== 1 || !patch || !surfaceMatches(k.surfaceData(face), patch)) return;
  if (!near(k.getSurfaceArea(face), patch.area) || !trims(k, face, patch)) return;
  return patch;
}

// Face positions are temporary keys into this one kernel instance. Only named
// roles, qualified by the source digest, survive the conversion.
export function resolvePatches(k: TessellationKernel, solid: number, expected: NonNullable<ReturnType<typeof expectedSolid>>) {
  if (!k.isSolid(solid) || !k.isValid(solid) || !near(k.getVolume(solid), expected.volume)) return;
  const faces = k.getSubShapes(solid, "face");
  if (faces.length !== expected.patches.length || faces.some(face => k.hasTriangulation(face))) return;
  const patches = new Set<Patch>();
  for (const face of faces) {
    const patch = match(k, face, expected.patches);
    if (!patch) return;
    patches.add(patch);
  }
  return patches.size === faces.length ? [...patches] : undefined;
}
