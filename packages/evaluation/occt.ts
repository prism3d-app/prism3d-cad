import type { Adapter } from "./adapter";
import { sha256, type Pins, type Recipe, type Reply, type Signature } from "./protocol";
import { buildSolid, type SolidKernel } from "./solid";
import { bodyLimit, bore, solidSession, xyz, type SolidRequest } from "./solid-worker";
import { isProfile, profileAdmission, profileInputs } from "./profile";
import { isSections, sectionsAdmission } from "./sections";
import { isFinish, prismSelectionFormat, selectionAdmission } from "./prism-selection";
import { isOccurrence, keepsSeed, occurrenceAdmission } from "./occurrences";
import { isOutline, outlineAdmission, prismOutlineFormat } from "./prism-outline";
import { capAdmission, prismReceiptFormat } from "./prism-cap";
import { capFeature, isHole, validHole } from "./prism-holes";

export type { SolidKernel, SolidRequest };
export { profileFormat, type ProfileBinding } from "./profile";
export { prismSelectionFormat, type PrismReceipt, type PrismSelection } from "./prism-selection";
export { prismReceiptFormat } from "./prism-cap";
export { prismOutlineFormat, type PrismOutline } from "./prism-outline";
export const brepFormat = "solid.occt.binary.v4";
export const stepFormat = "solid.step";

function operation(name: string, inputs: string[], parameters: string[], outputs = [brepFormat]) {
  return { signature: { operation: `solid.${name}`, version: 1, inputs, outputs }, parameters };
}

const definitions = [
  operation("extrude", [], xyz),
  // Profile extents have alternatives; profileAdmission checks their exact keys and ranges.
  operation("extrude-profile", profileInputs, []),
  operation("cut-profile", [brepFormat, ...profileInputs], []),
  operation("revolve-profile", profileInputs, []),
  operation("sweep-profile", [...profileInputs, ...profileInputs], []),
  operation("loft-profiles", [...profileInputs, ...profileInputs], []),
  operation("fillet-profile", [brepFormat, ...profileInputs, prismSelectionFormat], ["radiusMm"]),
  operation("chamfer-profile", [brepFormat, ...profileInputs, prismSelectionFormat], ["distanceMm"]),
  operation("draft-profile", [brepFormat, ...profileInputs, prismSelectionFormat], ["angleDeg"]),
  operation("shell-profile", [brepFormat, ...profileInputs, prismReceiptFormat], ["wallMm"]),
  operation("hole-profile", [brepFormat, ...profileInputs, prismReceiptFormat], []),
  operation("tap-profile", [brepFormat, ...profileInputs, prismReceiptFormat], []),
  operation("raise-outline", [brepFormat, ...profileInputs, prismOutlineFormat], []),
  operation("engrave-outline", [brepFormat, ...profileInputs, prismOutlineFormat], []),
  operation("revolve", [], ["innerMm", "outerMm", "heightMm", "angleDeg"]),
  operation("sweep", [], ["sideMm", "heightMm"]),
  operation("loft", [], ["sideMm", "endMm", "heightMm"]),
  operation("taper", [], ["sideMm", "heightMm", "angleDeg"]),
  operation("thread", [], ["radiusMm", "pitchMm", "heightMm"]),
  operation("outline", [], ["strokeMm", "heightMm"]),
  operation("bracket", [], [...xyz, "thicknessMm", ...bore]),
  operation("enclosure", [], [...xyz, "wallMm"]),
  operation("import", [stepFormat], []),
  operation("holes", [brepFormat], [...bore, "count", "pitchMm"]),
  operation("fillet", [brepFormat], ["radiusMm"]),
  operation("chamfer", [brepFormat], ["distanceMm"]),
  operation("shell", [brepFormat], ["wallMm"]),
  ...Array.from({ length: 8 }, (_, i) =>
    operation("pattern", [brepFormat], ["count", "pitchMm"], Array(i + 1).fill(brepFormat))),
  operation("difference", [brepFormat, brepFormat], []),
  operation("pair", [brepFormat, brepFormat], [], [brepFormat, brepFormat]),
  ...Array.from({ length: 7 }, (_, i) =>
    operation("linear-members", [brepFormat], [], Array(i + 2).fill(brepFormat))),
  operation("mirror-body", [brepFormat], [], [brepFormat, brepFormat]),
  operation("split-x", [brepFormat], [], [brepFormat, brepFormat]),
  operation("join-overlap", [brepFormat, brepFormat], []),
];

function validPattern({ inputs, outputs, parameters }: Recipe) {
  const source = inputs[0]!;
  const ids = new Set(outputs.map(output => output.id));
  return !source.references.length && outputs.length === parameters["count"]
    && outputs.every((_, i) => ids.has(`${source.id}/${i}`));
}

function validRoles(recipe: Recipe) {
  const { operation, inputs, outputs } = recipe;
  if (inputs.some(input => input.space !== "design")) return false;
  if (operation === "solid.pattern") return validPattern(recipe);
  if (inputs.length === 1 && inputs[0]!.representation === brepFormat) {
    return inputs[0]!.references.length === 1 && outputs[0]!.id === inputs[0]!.id;
  }
  if (inputs.some(input => input.references.length !== 0)) return false;
  if (operation === "solid.difference") return outputs[0]!.id === inputs[0]!.id;
  if (operation === "solid.pair") return outputs.every(out => inputs.some(input => input.id === out.id));
  return true;
}

function inRange(key: string, parameters: Recipe["parameters"]) {
  const value = parameters[key];
  if (value === undefined) return false;
  if (key === "count") return Number.isInteger(value) && value >= 1 && value <= 16;
  if (key === "pitchMm" && parameters["count"] === 1) return value === 0;
  return value >= 0.01 && value <= 1000;
}

function validParameters(recipe: Recipe) {
  if (isHole(recipe.operation)) return validHole(recipe);
  const keys = definitions.find(d => d.signature.operation === recipe.operation)?.parameters;
  if (!keys || keys.length !== Object.keys(recipe.parameters).length) return false;
  if (recipe.operation === "solid.draft-profile") {
    const degrees = Math.abs(recipe.parameters["angleDeg"]!);
    return degrees >= 0.01 && degrees <= 30;
  }
  return keys.every(key => inRange(key, recipe.parameters));
}

function admission(recipe: Recipe) {
  if (isOutline(recipe.operation)) return outlineAdmission(recipe);
  if (isOccurrence(recipe.operation)) return occurrenceAdmission(recipe) ? undefined : "unsupported";
  if (isProfile(recipe.operation)) return profileAdmission(recipe);
  if (isSections(recipe.operation)) return sectionsAdmission(recipe);
  if (!validParameters(recipe)) return "unsupported";
  if (capFeature(recipe.operation)) return capAdmission(recipe);
  if (isFinish(recipe.operation)) return selectionAdmission(recipe);
  return validRoles(recipe) ? undefined : "unsupported";
}

/** One host-created disposable worker per operation. The SDK never loads a kernel. */
export function occtAdapter(pins: Pins, createWorker: () => Worker): Adapter {
  const operations: Signature[] = structuredClone(definitions.map(d => d.signature));
  return {
    description: { pins, operations },
    requirements(recipe) {
      const refusal = admission(recipe);
      if (refusal) return refusal === "limit" ? "limit" : null;
      if (recipe.inputs.some(input => input.bytes > bodyLimit)) return "limit";
      return { workingBytes: 1024 ** 3, outputBytes: bodyLimit * recipe.outputs.length, errorMm: 0.001 };
    },
    open: () => solidSession(createWorker()),
  };
}

function serialize(kernel: SolidKernel, { recipe, id, recipeSha256, sources }: SolidRequest, bodies: Map<string, number>): Reply {
  const outputs = [];
  for (const port of recipe.outputs) {
    const shape = bodies.get(port.id);
    if (shape === undefined) return { id, recipeSha256, ok: false, reason: "failed" };
    // OCCT can change bytes on a binary round trip, even without an edit.
    if (keepsSeed(recipe.operation) && port.id === recipe.inputs[0]!.id) {
      outputs.push({ ...port, data: sources[0]! });
      continue;
    }
    const bytes = kernel.toBREPBinary(shape);
    if (bytes.byteLength > bodyLimit) return { id, recipeSha256, ok: false, reason: "limit" };
    outputs.push({ ...port, data: new Blob([new Uint8Array(bytes)]) });
  }
  return { id, recipeSha256, ok: true, outputs };
}

/** In the trusted worker, verify engine bytes before asking the host to initialize its binding. */
export async function runOcct(
  request: SolidRequest, wasm: ArrayBuffer, open: (bytes: ArrayBuffer) => Promise<SolidKernel & Disposable>,
): Promise<Reply> {
  const { id, recipeSha256, recipe, sources } = request;
  const invocation = { id, recipeSha256 };
  try {
    if (sources.some(source => source.size > bodyLimit)) return { ...invocation, ok: false, reason: "limit" };
    if (await sha256(wasm) !== recipe.pins.engine) return { ...invocation, ok: false, reason: "unavailable" };
    using kernel = await open(wasm);
    const result = await buildSolid(kernel, recipe, sources);
    if (!result.ok) return { ...invocation, ...result };
    return serialize(kernel, request, result.bodies);
  } catch {
    return { ...invocation, ok: false, reason: "failed" };
  }
}
