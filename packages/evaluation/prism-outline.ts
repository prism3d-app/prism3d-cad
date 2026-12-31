import { contours, coordinate, loop, nested, type Contour, type Loop } from "./outline";
import { prismReceipt, readPrism, type PrismReceipt } from "./prism-selection";
import { json, profilePorts } from "./profile";
import { prismFaces, type Profile } from "./profile-wire";
import { fields, type Recipe, type Repair, type Source } from "./protocol";
import type { SolidKernel } from "./solid";

export const prismOutlineFormat = "solid.prism-outline.v1";
export interface PrismOutline extends PrismReceipt {
  readonly contours: readonly Contour[];
}

export function isOutline(operation: string) {
  return operation === "solid.raise-outline" || operation === "solid.engrave-outline";
}

function parameters(p: Recipe["parameters"]) {
  if (!fields(p, ["depthMm", "offsetXMm", "offsetYMm", "minWidthMm"])) return false;
  const size = (v: number) => v >= 0.01 && v <= 1000;
  return size(p["depthMm"]!) && size(p["minWidthMm"]!) && coordinate(p["offsetXMm"]) && coordinate(p["offsetYMm"]);
}

function outlinePort(art: Source) {
  return art.id === "feature/outline" && art.space === "design" && [1, 2].includes(art.references.length);
}

export function outlineAdmission({ inputs, outputs, parameters: p }: Recipe) {
  const stock = inputs[0]!, art = inputs[4]!;
  if (!parameters(p) || stock.space !== "design" || stock.id !== outputs[0]!.id) return "unsupported";
  if (stock.references.length !== 1 || !outlinePort(art)) return "unsupported";
  if (art.bytes > 131072) return "limit";
  return profilePorts(inputs.slice(1, 4), false);
}

function checkedLoops(request: Recipe, contours: Contour[], profile: Profile, z: number) {
  const p = request.parameters;
  const offset = { x: p["offsetXMm"]!, y: p["offsetYMm"]!, z };
  const min = p["minWidthMm"]! + 2 * request.toleranceMm;
  const bad = (index: number): Repair => ({
    inputId: "feature/outline", reference: contours[index]!.id, reason: "invalid-feature",
  });
  const outer = loop(contours[0]!, profile, offset, min);
  if (!outer || outer.area <= 0) return bad(0);
  if (!contours[1]) return { outer, inner: null };
  const inner = loop(contours[1], profile, offset, min);
  if (!inner || !nested(outer, inner, min)) return bad(1);
  return { outer, inner };
}

export async function readOutline(request: Recipe, sources: readonly Blob[]) {
  const pick = json(await sources[4]!.arrayBuffer(), true);
  if (!prismReceipt(pick, ["contours"])) return "unsupported";
  const loops = pick["contours"];
  if (!contours(loops, request.inputs[4]!.references)) return "unsupported";
  const { id: inputId, references } = request.inputs[0]!;
  if (references[0] !== `${pick.producer}/end`) return "unsupported";
  const prism = await readPrism(request, sources, pick);
  if (typeof prism === "string" || "reason" in prism) return prism;
  const checked = checkedLoops(request, loops, prism.profile, prism.depth);
  if ("reason" in checked) return checked;
  return { ...prism, ...checked, inputId, reference: references[0] };
}

type Pick = { inputId: string; reference: string; profile: Profile; depth: number; outer: Loop; inner: Loop | null };

function wire(k: SolidKernel, loop: Loop) {
  return k.makeWire(loop.edges.map(({ a, b }) => k.makeLineEdge(a, b)));
}

function outlineFace(k: SolidKernel, { outer, inner }: Pick) {
  const face = k.makeFace(wire(k, outer));
  if (!inner) return face;
  if (!("addHolesInFace" in k) || typeof k.addHolesInFace !== "function") return;
  return k.addHolesInFace(face, [wire(k, inner)]) as number;
}

function toolResult(k: SolidKernel, stock: number, face: number, depth: number, raise: boolean) {
  const tool = k.extrude(face, 0, 0, raise ? depth : -depth);
  if (!k.isValid(tool)) return "failed";
  if (!raise) return k.cut(stock, tool);
  if (!("fuse" in k) || typeof k.fuse !== "function") return "unsupported";
  return k.fuse(stock, tool) as number;
}

function change(k: SolidKernel, stock: number, pick: Pick, size: number, raise: boolean) {
  const face = outlineFace(k, pick);
  if (face === undefined) return "unsupported";
  if (!k.isValid(face)) return "failed";
  const result = toolResult(k, stock, face, size, raise);
  if (typeof result !== "number") return result;
  const delta = (k.getVolume(result) - k.getVolume(stock)) * (raise ? 1 : -1);
  const volume = size * (pick.outer.area + (pick.inner?.area ?? 0));
  return delta > 0 && Math.abs(delta - volume) <= Math.min(1e-6, volume * 1e-6) ? result : "failed";
}

export function markPrism(k: SolidKernel, stock: number, pick: Pick, recipe: Recipe) {
  const { depth, inputId, reference } = pick;
  const faces = prismFaces(k, stock, pick.profile, depth);
  if (!(faces instanceof Map)) {
    if (faces.name !== "end") return "failed";
    const reason = faces.issue === "missing" ? "missing-reference" : "ambiguous-reference";
    return { inputId, reference, reason } as const;
  }
  const size = recipe.parameters["depthMm"]!;
  const raise = recipe.operation === "solid.raise-outline";
  if (!raise && depth - size <= recipe.toleranceMm) return { inputId, reference, reason: "invalid-feature" } as const;
  return change(k, stock, pick, size, raise);
}
