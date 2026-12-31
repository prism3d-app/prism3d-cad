import type { Failure, Recipe, Repair, Source } from "./protocol";
import { constructProfile, finish, type FeatureKernel } from "./features";
import { isProfile, readProfile } from "./profile";
import { revolveProfile } from "./profile-turn";
import { isSections, readSections } from "./sections";
import { makeSections } from "./section-checks";
import { prismFaces, type Profile } from "./profile-wire";
import { isFinish, readSelection } from "./prism-selection";
import { finishEdge } from "./prism-edge";
import { isOccurrence, occurrences } from "./occurrences";
import { isOutline, markPrism, readOutline } from "./prism-outline";
import { locateCap, readCap } from "./prism-cap";
import { draftPrism, shellPrism } from "./prism-walls";
import { capFeature, drillPrism, isHole } from "./prism-holes";

type Point = { x: number; y: number; z: number };
type Bounds = { xmin: number; ymin: number; zmin: number; xmax: number; ymax: number; zmax: number };

/** Structural subset of the pinned binding; numeric handles never leave this worker. */
export interface SolidKernel extends FeatureKernel {
  makeBox(x: number, y: number, z: number): number;
  makeCylinder(radius: number, height: number): number;
  makeLineEdge(start: Point, end: Point): number;
  makeWire(edges: number[]): number;
  makeFace(wire: number): number;
  extrude(shape: number, x: number, y: number, z: number): number;
  translate(shape: number, x: number, y: number, z: number): number;
  cut(stock: number, tool: number): number;
  importStep(data: ArrayBuffer): number;
  fromBREPBinary(data: Uint8Array): number;
  toBREPBinary(shape: number): Uint8Array;
  getSubShapes(shape: number, type: "solid" | "face" | "edge"): number[];
  isValid(shape: number): boolean;
  isSolid(shape: number): boolean;
  getVolume(shape: number): number;
  getBoundingBox(shape: number): Bounds;
}

type Built = { ok: true; bodies: Map<string, number> } | { ok: false; reason: Failure } | ({ ok: false } & Repair);
type Params = Recipe["parameters"];
const unsupported = { ok: false, reason: "unsupported" } as const;
const margin = 0.001;

function single(k: SolidKernel, shape: number): number {
  if (!k.isSolid(shape) || !k.isValid(shape)) throw new RangeError("Invalid solid");
  const volume = k.getVolume(shape);
  if (!(volume > 0 && Number.isFinite(volume))) throw new RangeError("Invalid volume");
  return shape;
}

// OCCT can wrap even a one-solid Boolean result in a compound. Do not apply
// this unwrapping rule to imports: an assembly may also contain loose geometry.
function cut(k: SolidKernel, stock: number, tool: number) {
  return oneResult(k, k.cut(stock, tool));
}

function oneResult(k: SolidKernel, result: number) {
  if (!k.isValid(result)) return "failed";
  const solids = k.getSubShapes(result, "solid");
  if (!solids.length) return "empty-result";
  if (solids.length !== 1) return "disconnected-result";
  return single(k, solids[0]!);
}

function extrude(k: SolidKernel, p: Params) {
  const x = p["lengthMm"]!, y = p["widthMm"]!;
  const points = [{ x: 0, y: 0, z: 0 }, { x, y: 0, z: 0 }, { x, y, z: 0 }, { x: 0, y, z: 0 }];
  return prism(k, points.map((start, i) => ({ start, end: points[(i + 1) % 4]! })), p["heightMm"]!);
}

function prism(k: SolidKernel, sides: { start: Point; end: Point }[], depth: number) {
  const edges = sides.map(({ start, end }) => k.makeLineEdge(start, end));
  return k.extrude(k.makeFace(k.makeWire(edges)), 0, 0, depth);
}

function extrudeProfile(k: SolidKernel, profile: Profile, depth: number) {
  let shape = single(k, prism(k, profile.edges, depth));
  if (profile.hole) {
    const { center, radius } = profile.hole;
    const cylinder = k.translate(k.makeCylinder(radius, depth + 2), center.x, center.y, -1);
    const result = cut(k, shape, cylinder);
    if (typeof result !== "number") return result;
    shape = result;
  }
  if (Math.abs(k.getVolume(shape) - profile.area * depth) > 0.001) return "failed";
  if (!(prismFaces(k, shape, profile, depth) instanceof Map)) return "failed";
  return shape;
}

function enclosure(k: SolidKernel, p: Params) {
  const x = p["lengthMm"]!, y = p["widthMm"]!, z = p["heightMm"]!, wall = p["wallMm"]!;
  if (Math.min(x - 2 * wall, y - 2 * wall, z - wall) < margin) return "unsupported";
  const cavity = k.translate(k.makeBox(x - 2 * wall, y - 2 * wall, z), wall, wall, wall);
  return cut(k, k.makeBox(x, y, z), cavity);
}

function fits(p: Params, left: number, right: number, width: number, height: number) {
  const x = p["centerXMm"]!, y = p["centerYMm"]!, r = p["radiusMm"]!, depth = p["depthMm"]!;
  const last = x + ((p["count"] ?? 1) - 1) * (p["pitchMm"] ?? 0);
  const clearance = Math.min(x - left, right - last, y, width - y) - r;
  if (clearance < margin || (depth !== height && height - depth < margin)) return false;
  return !p["pitchMm"] || p["pitchMm"] >= 2 * r + margin;
}

function drill(k: SolidKernel, stock: number, p: Params, top: number) {
  const radius = p["radiusMm"]!, depth = p["depthMm"]!;
  const cutter = k.makeCylinder(radius, depth + 1);
  for (let i = 0; i < (p["count"] ?? 1); ++i) {
    const x = p["centerXMm"]! + i * (p["pitchMm"] ?? 0);
    const result = cut(k, stock, k.translate(cutter, x, p["centerYMm"]!, top - depth));
    if (typeof result !== "number") return result;
    stock = result;
  }
  return stock;
}

function bracket(k: SolidKernel, p: Params) {
  const x = p["lengthMm"]!, y = p["widthMm"]!, z = p["heightMm"]!, t = p["thicknessMm"]!;
  if (z - t < margin || !fits(p, t, x, y, t)) return "unsupported";
  const notch = k.translate(k.makeBox(x, y + 2, z), t, -1, t);
  const blank = cut(k, k.makeBox(x, y, z), notch);
  return typeof blank === "number" ? drill(k, blank, p, t) : blank;
}

function body(id: string, shape: number | Failure): Built {
  if (typeof shape !== "number") return { ok: false, reason: shape };
  return { ok: true, bodies: new Map([[id, shape]]) };
}

function boundaryPlanes(k: SolidKernel, faces: number[], bounds: Bounds) {
  const planes = new Set<string>();
  for (const face of faces) {
    const b = k.getBoundingBox(face);
    for (const axis of ["x", "y", "z"] as const) {
      const min = b[`${axis}min`], max = b[`${axis}max`];
      if (min === max && (min === 0 || min === bounds[`${axis}max`])) planes.add(`${axis}:${min}`);
    }
  }
  return planes.size;
}

function rectangular(k: SolidKernel, stock: number, faces: number[], bounds: Bounds) {
  if (faces.length !== 6 || bounds.xmin !== 0 || bounds.ymin !== 0 || bounds.zmin !== 0) return false;
  if (boundaryPlanes(k, faces, bounds) !== 6) return false;
  const volume = bounds.xmax * bounds.ymax * bounds.zmax;
  return Number.isFinite(volume) && Math.abs(k.getVolume(stock) - volume) <= volume * 1e-10;
}

function horizontal(k: SolidKernel, faces: number[], z: number) {
  return faces.filter(face => {
    const bounds = k.getBoundingBox(face);
    return bounds.zmin === z && bounds.zmax === z;
  });
}

function holes(k: SolidKernel, source: Source, stock: number, p: Params): Built {
  const location = { inputId: source.id, reference: source.references[0]! };
  if (location.reference !== "stock/top") return { ok: false, ...location, reason: "missing-reference" };
  const bounds = k.getBoundingBox(stock);
  const { xmax, ymax, zmax } = bounds;
  const faces = k.getSubShapes(stock, "face");
  const tops = horizontal(k, faces, zmax);
  if (!tops.length) return { ok: false, ...location, reason: "missing-reference" };
  if (tops.length !== 1) return { ok: false, ...location, reason: "ambiguous-reference" };
  // Only a full rectangular blank at the design origin supports this datum.
  if (!rectangular(k, stock, faces, bounds)) return unsupported;
  if (!fits(p, 0, xmax, ymax, zmax)) return { ok: false, ...location, reason: "invalid-feature" };
  return body(source.id, drill(k, stock, p, zmax));
}

async function imported(k: SolidKernel, input: Blob) {
  const bytes = await input.arrayBuffer();
  if (!new TextDecoder().decode(bytes.slice(0, 13)).startsWith("ISO-10303-21;")) return "unsupported";
  return single(k, k.importStep(bytes));
}

function edit(k: SolidKernel, recipe: Recipe, stock: number): Built {
  const { operation, inputs, parameters } = recipe;
  const source = inputs[0]!;
  if (operation === "solid.holes") return holes(k, source, stock, parameters);
  if (operation === "solid.pattern") {
    const bodies = new Map<string, number>();
    for (const port of recipe.outputs) {
      const index = Number(port.id.slice(source.id.length + 1));
      bodies.set(port.id, single(k, k.translate(stock, parameters["pitchMm"]! * index, 0, 0)));
    }
    return { ok: true, bodies };
  }
  const result = finish(k, stock, recipe, () =>
    rectangular(k, stock, k.getSubShapes(stock, "face"), k.getBoundingBox(stock)));
  if (typeof result !== "number") return { ok: false, ...result };
  return body(source.id, oneResult(k, result));
}

function cutDepth(profile: Profile, p: Params, { xmax, ymax, zmax }: Bounds) {
  const inside = profile.edges.every(({ start: { x, y } }) => Math.min(x, y, xmax - x, ymax - y) >= margin);
  if (!inside || ![xmax, ymax, zmax].every(d => d >= 0.01 && d <= 1000)) return;
  if (p["through"] === 1) return { depth: zmax, tool: zmax + 1, through: true };
  const depth = p["distanceMm"]!;
  return zmax - depth >= margin ? { depth, tool: depth, through: false } : undefined;
}

function cutProfile(k: SolidKernel, stock: number, recipe: Recipe, profile: Profile): Built {
  const source = recipe.inputs[0]!;
  const location = { ok: false, inputId: source.id, reference: source.references[0]! } as const;
  const faces = k.getSubShapes(stock, "face");
  const bottoms = horizontal(k, faces, 0);
  if (location.reference !== "stock/bottom" || !bottoms.length) return { ...location, reason: "missing-reference" };
  if (bottoms.length !== 1) return { ...location, reason: "ambiguous-reference" };
  const bounds = k.getBoundingBox(stock);
  if (!rectangular(k, stock, faces, bounds)) return unsupported;
  const extent = cutDepth(profile, recipe.parameters, bounds);
  if (!extent) return { ...location, reason: "invalid-feature" };
  const tool = extrudeProfile(k, profile, extent.tool);
  if (typeof tool !== "number") return { ok: false, reason: tool };
  return subtractProfile(k, stock, tool, source, profile.area * extent.depth, extent.through && !!profile.hole);
}

function subtractProfile(k: SolidKernel, stock: number, tool: number, source: Source, volume: number, island: boolean): Built {
  const result = k.cut(stock, tool);
  const shape = oneResult(k, result);
  // The blank had one planar bottom. A disconnected result alone does
  // not prove that this particular datum was split.
  if (shape === "disconnected-result" && horizontal(k, k.getSubShapes(result, "face"), 0).length > 1) {
    return { ok: false, inputId: source.id, reference: source.references[0]!, reason: "split-reference" };
  }
  if (typeof shape !== "number") return { ok: false, reason: shape };
  if (island) return { ok: false, reason: "failed" };
  const removed = k.getVolume(stock) - k.getVolume(shape);
  if (!(removed > 0 && Math.abs(removed - volume) <= 0.001)) return { ok: false, reason: "failed" };
  return body(source.id, shape);
}

async function load(k: SolidKernel, blob: Blob) {
  return single(k, k.fromBREPBinary(new Uint8Array(await blob.arrayBuffer())));
}

async function pristine(k: SolidKernel, profile: Profile, depth: number, stock: Blob) {
  // A coherent digest pair alone doesn't establish that this is the
  // original, unmodified extrusion. Replay it before importing stock.
  const replay = extrudeProfile(k, profile, depth);
  if (typeof replay !== "number") return replay;
  const bytes = new Uint8Array(await stock.arrayBuffer());
  const expected = k.toBREPBinary(replay);
  if (expected.length !== bytes.length || !expected.every((b, i) => b === bytes[i])) return "unsupported";
  return single(k, k.fromBREPBinary(bytes));
}

function requestPick(recipe: Recipe, sources: readonly Blob[]) {
  if (capFeature(recipe.operation)) return readCap(recipe, sources);
  return isOutline(recipe.operation) ? readOutline(recipe, sources) : readSelection(recipe, sources);
}

type Selection = Exclude<Awaited<ReturnType<typeof requestPick>>, string | Repair>;

function applyFeature(k: SolidKernel, recipe: Recipe, stock: number, pick: Selection) {
  if ("outer" in pick) return markPrism(k, stock, pick, recipe);
  if ("wall" in pick) {
    return recipe.operation === "solid.draft-profile" ? draftPrism(k, stock, pick, recipe.parameters["angleDeg"]!)
      : finishEdge(k, stock, pick, recipe);
  }
  const cap = locateCap(k, stock, pick);
  if (typeof cap !== "number") return cap;
  if (isHole(recipe.operation)) return drillPrism(k, stock, pick, recipe.parameters, result => oneResult(k, result));
  return shellPrism(k, stock, cap, pick, recipe.parameters["wallMm"]!);
}

async function finishPrism(k: SolidKernel, recipe: Recipe, sources: readonly Blob[]): Promise<Built> {
  const pick = await requestPick(recipe, sources);
  if (typeof pick === "string") return { ok: false, reason: pick };
  if ("reason" in pick) return { ok: false, ...pick };
  const stock = await pristine(k, pick.profile, pick.depth, sources[0]!);
  if (typeof stock !== "number") return { ok: false, reason: stock };
  const result = applyFeature(k, recipe, stock, pick);
  if (typeof result === "object") return { ok: false, ...result };
  return body(pick.inputId, typeof result === "number" ? oneResult(k, result) : result);
}

async function fromSections(k: SolidKernel, recipe: Recipe, sources: readonly Blob[]): Promise<Built> {
  const pair = await readSections(recipe, sources);
  if (typeof pair === "string") return { ok: false, reason: pair };
  if ("reason" in pair) return { ok: false, ...pair };
  const result = makeSections(k, pair);
  return body(recipe.outputs[0]!.id, typeof result === "number" ? oneResult(k, result) : result);
}

async function fromSketch(k: SolidKernel, recipe: Recipe, sources: readonly Blob[]): Promise<Built> {
  const checked = await readProfile(recipe, sources);
  if (typeof checked === "string") return { ok: false, reason: checked };
  if ("reason" in checked) return { ok: false, ...checked };
  const id = recipe.outputs[0]!.id;
  if (recipe.operation === "solid.cut-profile") return cutProfile(k, await load(k, sources[0]!), recipe, checked);
  if (recipe.operation === "solid.revolve-profile") {
    const turned = revolveProfile(k, checked, recipe.parameters["angleDeg"]!);
    return body(id, typeof turned === "number" ? oneResult(k, turned) : turned);
  }
  return body(id, extrudeProfile(k, checked, recipe.parameters["distanceMm"]!));
}

async function fromBodies(k: SolidKernel, recipe: Recipe, sources: readonly Blob[]): Promise<Built> {
  const { operation, inputs } = recipe;
  const first = await load(k, sources[0]!);
  if (isOccurrence(operation)) {
    const second = sources[1] ? await load(k, sources[1]) : undefined;
    const result = occurrences(k, recipe, first, second);
    return typeof result === "string" ? { ok: false, reason: result } : { ok: true, bodies: result };
  }
  if (inputs.length === 1) return edit(k, recipe, first);
  const second = await load(k, sources[1]!);
  if (operation === "solid.difference") return body(inputs[0]!.id, cut(k, first, second));
  if (operation !== "solid.pair") return unsupported;
  return { ok: true, bodies: new Map([[inputs[0]!.id, first], [inputs[1]!.id, second]]) };
}

export async function buildSolid(k: SolidKernel, recipe: Recipe, sources: readonly Blob[]): Promise<Built> {
  const { operation, inputs } = recipe;
  if (isSections(operation)) return fromSections(k, recipe, sources);
  if (isProfile(operation)) return fromSketch(k, recipe, sources);
  if (isFinish(operation) || isOutline(operation) || capFeature(operation)) return finishPrism(k, recipe, sources);
  if (inputs.length === 0) return construct(k, recipe);
  if (operation === "solid.import") return body(recipe.outputs[0]!.id, await imported(k, sources[0]!));
  return fromBodies(k, recipe, sources);
}

function construct(k: SolidKernel, recipe: Recipe): Built {
  const { operation, parameters: p } = recipe;
  const id = recipe.outputs[0]!.id;
  switch (operation) {
    case "solid.extrude": return body(id, single(k, extrude(k, p)));
    case "solid.bracket": return body(id, bracket(k, p));
    case "solid.enclosure": return body(id, enclosure(k, p));
    default: {
      const result = constructProfile(k, operation, p);
      return typeof result === "number" ? body(id, oneResult(k, result)) : unsupported;
    }
  }
}
