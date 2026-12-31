import { decodeMesh, inspectMesh, type Mesh } from "../analysis/index.ts";
import { maxMeshBytes } from "../analysis/geometry.ts";
import { identifier, parseRecipe, sha256, validPlacements, type Evaluated, type Result } from "../evaluation/protocol.ts";
import { meshFormat } from "../evaluation/manifold.ts";
import type { CheckedPart, ManufacturingPlan, ManufacturingResult, Opening, Part, Refused } from "./contract.ts";
import { measureOpening } from "./opening.ts";
import { matchesPose, snapshotPlan } from "./plan.ts";

export type { CheckedPart, ManufacturingPlan, ManufacturingResult, Opening, OpeningCheck, Part, Refused } from "./contract.ts";
export { tessellateSolid, type Conversion } from "./tessellate.ts";
export type { TessellationKernel } from "./patches.ts";

type Receipt = Extract<Result, { ok: true }>;

function validReceipt(result: Result): result is Receipt {
  return result.ok === true && identifier(result.provenance.id)
    && Array.isArray(result.outputs) && result.outputs.length >= 1 && result.outputs.length <= 2;
}

function receipts(results: readonly Result[]): Receipt[] | undefined {
  if (!Array.isArray(results) || !results.length || results.length > 2) return;
  if (!results.every(validReceipt)) return;
  const copies: Result[] = structuredClone([...results]);
  return copies.every(validReceipt) ? copies : undefined;
}

function validOutput(output: Evaluated) {
  return output.space === "design" && output.units === "mm" && !("transform" in output)
    && output.representation === meshFormat && output.data instanceof Blob;
}

function portsMatch({ provenance, outputs }: Receipt, parts: readonly Part[]) {
  const ports = provenance.recipe.outputs;
  return ports.length === outputs.length && outputs.every(output =>
    ports.some(port => port.id === output.id && port.representation === meshFormat)
    && parts.some(part => part.id === output.id));
}

async function checkRecipe(result: Receipt, parts: readonly Part[]): Promise<Refused["reason"] | undefined> {
  const { provenance, outputs } = result;
  const first = parts.find(p => p.id === outputs[0]!.id);
  if (!first) return "outputs";
  const { recipeJson } = first;
  const recipe = parseRecipe(recipeJson);
  if (typeof recipe === "string" || !validPlacements(recipe)) return "invalid-plan";
  if (await sha256(new TextEncoder().encode(recipeJson)) !== provenance.recipeSha256
    || JSON.stringify(recipe) !== JSON.stringify(provenance.recipe)) return "stale";
  const sameRecipe = parts.filter(p => p.recipeJson === recipeJson);
  return portsMatch(result, sameRecipe) ? undefined : "outputs";
}

async function readOutput(output: Evaluated, digest: string): Promise<ArrayBuffer | Refused> {
  if (!validOutput(output)) return { ok: false, reason: "invalid-result" };
  const data = Blob.prototype.slice.call(output.data);
  if (data.size > maxMeshBytes) return { ok: false, reason: "limit" };
  const bytes = await data.arrayBuffer();
  if (output.bytes !== bytes.byteLength || output.sha256 !== digest || await sha256(bytes) !== digest) {
    return { ok: false, reason: "bytes" };
  }
  return bytes;
}

function dimensions(mesh: Mesh, part: Part & { opening?: Opening }) {
  const { volumeMm3, volumeErrorMm3 } = inspectMesh(mesh);
  if (volumeMm3 === null || volumeErrorMm3 === null) return "topology";
  if (!matchesPose(mesh, part.pose)) return "pose";
  const opening = part.opening ? measureOpening(mesh, part.opening) : null;
  if (part.opening && !opening) return "opening";
  return { volumeMm3, volumeErrorMm3, opening };
}

async function checkPart(part: ManufacturingPlan["parts"][number], result: Receipt, limit: number): Promise<CheckedPart | Refused> {
  const { id, sha256: digest, surfaceErrorMm, pose } = part;
  const output = result.outputs.find(o => o.id === id)!;
  const { recipe, recipeSha256 } = result.provenance;
  if (surfaceErrorMm > recipe.toleranceMm || recipe.toleranceMm > limit) return { ok: false, reason: "surface" };
  const bytes = await readOutput(output, digest);
  if ("reason" in bytes) return bytes;
  const mesh = decodeMesh(new Uint8Array(bytes), surfaceErrorMm);
  const measured = dimensions(mesh, part);
  if (typeof measured === "string") return { ok: false, reason: measured };
  return {
    id, representation: meshFormat, space: "design", units: "mm", sha256: digest,
    bytes: bytes.byteLength, data: new Blob([bytes]), provenance: { id: result.provenance.id, recipeSha256 },
    pose, surfaceErrorMm, components: 1, ...measured,
  };
}

async function assemble(plan: ManufacturingPlan, results: Receipt[]): Promise<ManufacturingResult> {
  const byId = new Map<string, Receipt>();
  for (const result of results) {
    const reason = await checkRecipe(result, plan.parts);
    if (reason) return { ok: false, reason };
    for (const { id } of result.outputs) {
      if (byId.has(id)) return { ok: false, reason: "outputs" };
      byId.set(id, result);
    }
  }
  const parts: CheckedPart[] = [];
  for (const part of plan.parts) {
    const result = byId.get(part.id);
    if (!result) return { ok: false, reason: "outputs", partId: part.id };
    const checked = await checkPart(part, result, plan.surfaceToleranceMm);
    if ("reason" in checked) return { ...checked, partId: part.id };
    parts.push(checked);
  }
  return { ok: true, mode: plan.mode, surfaceToleranceMm: plan.surfaceToleranceMm, parts };
}

/** Snapshot before the first await. The host still checks current revision and
 * authority on return, and owns any separate process advice. */
export async function validateManufacturing(plan: ManufacturingPlan, results: readonly Result[]): Promise<ManufacturingResult> {
  try {
    const snapshot = snapshotPlan(plan);
    if (!snapshot) return { ok: false, reason: "invalid-plan" };
    const copies = receipts(results);
    if (!copies) return { ok: false, reason: "invalid-result" };
    return await assemble(snapshot, copies);
  } catch {
    return { ok: false, reason: "invalid-result" };
  }
}
