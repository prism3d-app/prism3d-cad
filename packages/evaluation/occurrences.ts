import { fields, identifier, type Failure, type Recipe } from "./protocol";
import type { SolidKernel } from "./solid";

type Bounds = ReturnType<SolidKernel["getBoundingBox"]>;
type JoinKernel = SolidKernel & {
  common(a: number, b: number): number;
  distanceBetween(a: number, b: number): number;
  fuse(a: number, b: number): number;
};
type SplitKernel = SolidKernel & {
  surfaceType(face: number): string;
  split(body: number, tools: number[]): number;
};
type Bodies = Map<string, number>;
const unsupported = "unsupported";
const margin = 0.001;

export function keepsSeed(operation: string) {
  return operation === "solid.linear-members" || operation === "solid.mirror-body";
}

export function isOccurrence(operation: string) {
  return keepsSeed(operation) || operation === "solid.join-overlap" || operation === "solid.split-x";
}

function validMask(count: number, mask: number) {
  return Number.isInteger(mask) && mask >= 0 && mask < 2 ** count && mask % 2 === 0;
}

function slots(p: Recipe["parameters"]) {
  if (!fields(p, ["count", "pitchMm", "omitMask"])) return;
  const count = p["count"]!, pitch = p["pitchMm"]!, mask = p["omitMask"]!;
  if (!Number.isInteger(count) || count < 2 || count > 8) return;
  if (!(pitch >= 0.01 && pitch <= 1000) || !validMask(count, mask)) return;
  // Bit zero was rejected above, so the seed is always present.
  return Array.from({ length: count }, (_, i) => i).filter(i => !(mask & (1 << i)));
}

function producer(recipe: Recipe, seed: string) {
  const first = recipe.outputs.find(port => port.id !== seed);
  const name = first?.id.split("/")[0];
  return identifier(name) && name !== seed.split("/")[0] ? name : undefined;
}

function plane(p: Recipe["parameters"]) {
  return fields(p, ["planeXMm"]) && Math.abs(p["planeXMm"]!) <= 1000;
}

function expected(recipe: Recipe, seed: string, name: string) {
  const { operation, parameters } = recipe;
  if (operation === "solid.linear-members") {
    const members = slots(parameters);
    if (!members || members.length < 2) return;
    return members.map(i => i === 0 ? seed : `${name}/copy/${i}`);
  }
  if (!plane(parameters)) return;
  if (operation === "solid.mirror-body") return [seed, `${name}/mirror`];
  return [`${name}/negative`, `${name}/positive`];
}

function matches(recipe: Recipe, names: string[]) {
  const ids = new Set(recipe.outputs.map(port => port.id));
  return ids.size === recipe.outputs.length && ids.size === names.length
    && names.every(id => identifier(id) && ids.has(id));
}

function validOperands({ inputs, operation }: Recipe) {
  if (inputs.length !== (operation === "solid.join-overlap" ? 2 : 1)) return false;
  return inputs.every(input => input.space === "design" && !input.references.length);
}

export function occurrenceAdmission(recipe: Recipe) {
  const { inputs, operation, parameters } = recipe;
  if (!validOperands(recipe)) return false;
  const seed = inputs[0]!.id;
  if (operation === "solid.join-overlap") return fields(parameters, []) && matches(recipe, [seed]);
  const name = producer(recipe, seed);
  const names = name && expected(recipe, seed, name);
  return !!names && matches(recipe, names);
}

function valid(k: SolidKernel, shape: number) {
  return k.isValid(shape) && k.isSolid(shape) && k.getVolume(shape) > 0;
}

function copies(k: SolidKernel, recipe: Recipe, stock: number, name: string) {
  const { operation, parameters: p } = recipe;
  const bodies: Bodies = new Map([[recipe.inputs[0]!.id, stock]]);
  if (operation === "solid.mirror-body") {
    if (!("mirror" in k) || typeof k.mirror !== "function") return unsupported;
    const mirrored = k.mirror(stock, { x: p["planeXMm"]!, y: 0, z: 0 }, { x: 1, y: 0, z: 0 });
    bodies.set(`${name}/mirror`, mirrored);
  } else {
    for (const i of slots(p)!.slice(1)) bodies.set(`${name}/copy/${i}`, k.translate(stock, i * p["pitchMm"]!, 0, 0));
  }
  for (const shape of bodies.values()) {
    if (!valid(k, shape) || !near(k.getVolume(shape), k.getVolume(stock))) return "failed";
  }
  return bodies;
}

function canJoin(k: SolidKernel): k is JoinKernel {
  return "common" in k && typeof k.common === "function"
    && "distanceBetween" in k && typeof k.distanceBetween === "function"
    && "fuse" in k && typeof k.fuse === "function";
}

function canSplit(k: SolidKernel): k is SplitKernel {
  return "split" in k && typeof k.split === "function" && "surfaceType" in k && typeof k.surfaceType === "function";
}

function near(a: number, b: number) {
  return Math.abs(a - b) <= 1e-6;
}

function separated(distance: number) {
  if (distance === 0) return "contact-only";
  return Number.isFinite(distance) && distance >= margin ? "disjoint" : unsupported;
}

function overlap(k: JoinKernel, a: number, b: number) {
  const common = k.common(a, b);
  if (!k.isValid(common)) return "failed";
  const pieces = k.getSubShapes(common, "solid");
  if (!pieces.length) return separated(k.distanceBetween(a, b));
  if (pieces.length !== 1) return unsupported;
  const volume = k.getVolume(common);
  const smaller = Math.min(k.getVolume(a), k.getVolume(b));
  // This subset requires partial overlap, not containment or a coincident copy.
  if (!(volume > margin && smaller - volume > margin)) return unsupported;
  const box = k.getBoundingBox(common);
  if (Math.min(box.xmax - box.xmin, box.ymax - box.ymin, box.zmax - box.zmin) < margin) return unsupported;
  return volume;
}

function join(k: SolidKernel, a: number, b: number, target: string): Bodies | Failure {
  if (!canJoin(k)) return unsupported;
  const shared = overlap(k, a, b);
  if (typeof shared !== "number") return shared;
  const union = k.fuse(a, b);
  if (!k.isValid(union)) return "failed";
  const pieces = k.getSubShapes(union, "solid");
  if (pieces.length !== 1) return "disconnected-result";
  const result = pieces[0]!;
  const expected = k.getVolume(a) + k.getVolume(b) - shared;
  if (!valid(k, result) || !near(k.getVolume(result), expected)) return "failed";
  return new Map([[target, result]]);
}

const axes = ["x", "y", "z"] as const;

function block(k: SplitKernel, stock: number, b: Bounds) {
  const faces = k.getSubShapes(stock, "face");
  if (faces.length !== 6 || faces.some(face => k.surfaceType(face) !== "plane")) return false;
  const planes = new Set<number>();
  for (const axis of axes) {
    const lo = `${axis}min` as const, hi = `${axis}max` as const;
    for (const limit of [b[lo], b[hi]]) {
      const face = faces.find(id => k.getBoundingBox(id)[lo] === limit && k.getBoundingBox(id)[hi] === limit);
      if (face !== undefined) planes.add(face);
    }
  }
  return planes.size === 6 && near(k.getVolume(stock), volume(b));
}

function volume(b: Bounds) {
  return (b.xmax - b.xmin) * (b.ymax - b.ymin) * (b.zmax - b.zmin);
}

function cutter(k: SolidKernel, b: Bounds, x: number) {
  const points = [
    { x, y: b.ymin - 1, z: b.zmin - 1 }, { x, y: b.ymax + 1, z: b.zmin - 1 },
    { x, y: b.ymax + 1, z: b.zmax + 1 }, { x, y: b.ymin - 1, z: b.zmax + 1 },
  ];
  const edges = points.map((p, i) => k.makeLineEdge(p, points[(i + 1) % points.length]!));
  return k.makeFace(k.makeWire(edges));
}

function piece(k: SplitKernel, shape: number, expected: Bounds) {
  const measured = k.getBoundingBox(shape);
  return valid(k, shape) && block(k, shape, measured) && near(k.getVolume(shape), volume(expected))
    && axes.every(axis => near(measured[`${axis}min`], expected[`${axis}min`])
      && near(measured[`${axis}max`], expected[`${axis}max`]));
}

function split(k: SplitKernel, stock: number, x: number, name: string): Bodies | Failure {
  const b = k.getBoundingBox(stock);
  if (Math.min(x - b.xmin, b.xmax - x) < margin || !block(k, stock, b)) return unsupported;
  const cut = k.split(stock, [cutter(k, b, x)]);
  const solids = k.getSubShapes(cut, "solid");
  if (!k.isValid(cut) || solids.length !== 2) return "failed";
  const negative = solids.find(s => piece(k, s, { ...b, xmax: x }));
  const positive = solids.find(s => piece(k, s, { ...b, xmin: x }));
  if (negative === undefined || positive === undefined || negative === positive) return "failed";
  return new Map([[`${name}/negative`, negative], [`${name}/positive`, positive]]);
}

export function occurrences(k: SolidKernel, recipe: Recipe, first: number, second?: number): Bodies | Failure {
  if (!occurrenceAdmission(recipe)) return unsupported;
  const seed = recipe.inputs[0]!.id;
  if (recipe.operation === "solid.join-overlap") return join(k, first, second!, seed);
  const name = producer(recipe, seed)!;
  if (keepsSeed(recipe.operation)) return copies(k, recipe, first, name);
  if (!canSplit(k)) return unsupported;
  return split(k, first, recipe.parameters["planeXMm"]!, name);
}
