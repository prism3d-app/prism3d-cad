import { json, profilePorts, readProfile, type SolvedProfile } from "./profile";
import type { Edge } from "./profile-wire";
import { fields, hash, identifier, parseRecipe, sameBuild, sha256, type Recipe, type Repair, type Source } from "./protocol";

export const prismSelectionFormat = "solid.prism-selection.v1";

/** Invocation witness, not a replacement for the host's saved face pair. */
export interface PrismReceipt {
  readonly extrudeJson: string;
  readonly recipeSha256: string;
  readonly bodySha256: string;
  readonly producer: string;
  readonly sketchStep: string;
}

export interface PrismSelection extends PrismReceipt {
  readonly item: string;
  readonly from: string;
  readonly to: string;
}

export function isFinish(operation: string) {
  return ["solid.fillet-profile", "solid.chamfer-profile", "solid.draft-profile"].includes(operation);
}

export function selectionAdmission({ inputs, outputs }: Recipe) {
  const stock = inputs[0]!, pick = inputs[4]!;
  if (stock.space !== "design" || stock.id !== outputs[0]!.id || stock.references.length !== 2) return "unsupported";
  if (pick.space !== "design" || pick.id !== "feature/selection" || pick.references.length) return "unsupported";
  if (pick.bytes > 131072) return "limit";
  return profilePorts(inputs.slice(1, 4), false);
}

function component(value: unknown) {
  return identifier(value) && typeof value === "string" && !value.includes("/");
}

export function prismReceipt(value: unknown, extra: string[]): value is PrismReceipt & Record<string, unknown> {
  if (!fields(value, ["extrudeJson", "recipeSha256", "bodySha256", "producer", "sketchStep", ...extra])) return false;
  if (!identifier(value["sketchStep"]) || !component(value["producer"])) return false;
  return typeof value["extrudeJson"] === "string" && hash(value["recipeSha256"]) && hash(value["bodySha256"]);
}

function selection(value: unknown): value is PrismSelection {
  return prismReceipt(value, ["item", "from", "to"]) && component(value["item"])
    && identifier(value["from"]) && identifier(value["to"]);
}

// Both lists independently pass profilePorts (fixed occurrence IDs, frame
// and representations). Match byte identities and ordered references too.
function samePort(a: Source, b: Source) {
  return a.sha256 === b.sha256 && a.bytes === b.bytes && a.references.length === b.references.length
    && a.references.every((ref, i) => ref === b.references[i]);
}

function producedStock({ outputs }: Recipe, stock: Source) {
  return outputs.length === 1 && outputs[0]!.id === stock.id && outputs[0]!.representation === stock.representation;
}

function compatible(extrusion: Recipe, request: Recipe) {
  if (extrusion.operation !== "solid.extrude-profile" || extrusion.version !== 1) return false;
  if (extrusion.toleranceMm !== request.toleranceMm || !sameBuild(extrusion.pins, request.pins)) return false;
  return producedStock(extrusion, request.inputs[0]!) && extrusion.inputs.every((s, i) => samePort(s, request.inputs[i + 1]!));
}

async function producer(request: Recipe, pick: PrismReceipt) {
  if (pick.bodySha256 !== request.inputs[0]!.sha256) return;
  const extrusion = parseRecipe(pick.extrudeJson);
  if (typeof extrusion === "string" || profilePorts(extrusion.inputs, false)) return;
  if (!compatible(extrusion, request)) return;
  const digest = await sha256(new TextEncoder().encode(pick.extrudeJson));
  return digest === pick.recipeSha256 ? extrusion : undefined;
}

type Pair = { cap: string; wall: string; inputId: string; reference: string };
export type PrismPick = Pair & { edge: Edge; profile: SolvedProfile; producer: string; depth: number };

function pair(stock: Source, pick: PrismSelection): Pair | undefined {
  const wall = `side/${pick.item}`;
  const cap = ["start", "end"].find(name => stock.references.includes(`${pick.producer}/${name}`));
  const reference = `${pick.producer}/${wall}`;
  if (!cap || !stock.references.includes(reference)) return;
  return { cap, wall, reference, inputId: stock.id };
}

function witness(pick: PrismSelection, names: Pair, profile: SolvedProfile, depth: number): PrismPick | Repair | "unsupported" {
  const line = profile.lines.find(([id]) => id === pick.item);
  const { inputId, reference } = names;
  if (!line) return { inputId, reference, reason: "missing-reference" } as const;
  if (line[1] !== pick.from || line[2] !== pick.to) return { inputId, reference, reason: "invalid-feature" } as const;
  const edge = profile.edges.find(e => e.id === pick.item)!;
  return { ...names, profile, edge, depth, producer: pick.producer };
}

export async function readPrism(request: Recipe, sources: readonly Blob[], pick: PrismReceipt) {
  const extrusion = await producer(request, pick);
  if (!extrusion) return "unsupported";
  const profile = await readProfile(extrusion, sources.slice(1, 4));
  if (typeof profile === "string" || "reason" in profile) return profile;
  if (profile.hole || profile.sketchStep !== pick.sketchStep) return "unsupported";
  return { profile, depth: extrusion.parameters["distanceMm"]! };
}

export async function readSelection(request: Recipe, sources: readonly Blob[]) {
  const pick = json(await sources[4]!.arrayBuffer(), true);
  if (!selection(pick)) return "unsupported";
  const names = pair(request.inputs[0]!, pick);
  if (!names) return "unsupported";
  const prism = await readPrism(request, sources, pick);
  if (typeof prism === "string" || "reason" in prism) return prism;
  return witness(pick, names, prism.profile, prism.depth);
}
