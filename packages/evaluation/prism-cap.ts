import { json, profilePorts, type SolvedProfile } from "./profile";
import { prismFaces } from "./profile-wire";
import { prismReceipt, readPrism } from "./prism-selection";
import type { Recipe, Repair } from "./protocol";
import type { SolidKernel } from "./solid";

export const prismReceiptFormat = "solid.prism-receipt.v1";

export interface CapPick {
  readonly cap: "start" | "end";
  readonly inputId: string;
  readonly reference: string;
  readonly profile: SolvedProfile;
  readonly depth: number;
}

export function capAdmission({ inputs, outputs }: Recipe) {
  const stock = inputs[0]!, receipt = inputs[4]!;
  if (stock.space !== "design" || stock.id !== outputs[0]!.id || stock.references.length !== 1) return "unsupported";
  if (receipt.id !== "feature/prism" || receipt.space !== "design" || receipt.references.length) return "unsupported";
  if (receipt.bytes > 131072) return "limit";
  return profilePorts(inputs.slice(1, 4), false);
}

export async function readCap(request: Recipe, sources: readonly Blob[]): Promise<CapPick | Repair | "unsupported" | "limit"> {
  const pick = json(await sources[4]!.arrayBuffer(), true);
  if (!prismReceipt(pick, [])) return "unsupported";
  const { id: inputId, references } = request.inputs[0]!;
  const reference = references[0]!;
  const cap = (["start", "end"] as const).find(side => reference === `${pick.producer}/${side}`);
  if (!cap) return { inputId, reference, reason: "missing-reference" };
  const prism = await readPrism(request, sources, pick);
  if (typeof prism === "string" || "reason" in prism) return prism;
  return { ...prism, inputId, reference, cap };
}

/** Resolve only after byte-identical replay and reimport. The handle is
 * valid for this particular stock in this invocation, never for a rebuild. */
export function locateCap(k: SolidKernel, stock: number, pick: CapPick): number | Repair | "failed" {
  const { profile, depth, cap, inputId, reference } = pick;
  const faces = prismFaces(k, stock, profile, depth);
  if (faces instanceof Map) return faces.get(cap)!;
  if (faces.name !== cap) return "failed";
  return { inputId, reference, reason: faces.issue === "missing" ? "missing-reference" : "ambiguous-reference" };
}
