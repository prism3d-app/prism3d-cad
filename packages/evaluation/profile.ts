import { inRange } from "./guide";
import { sketchFormat, solutionFormat } from "./planegcs";
import { wire, type Profile } from "./profile-wire";
import { fields, hash, identifier, parseRecipe, sha256, type Recipe, type Repair, type Source } from "./protocol";
import { decode, errorMm, type Problem } from "./sketch";
import { measure } from "./sketch-checks";

export const profileFormat = "sketch.profile.v1";
export const profileInputs = [sketchFormat, solutionFormat, profileFormat];
const roles = ["profile/source", "profile/solution", "profile/binding"];
export const profileLimits = [32768, 8192, 131072];

/** The caller checks the actual current solve receipt before dispatch and adoption. */
export interface ProfileBinding {
  readonly solveJson: string;
  readonly recipeSha256: string;
  readonly solutionSha256: string;
  readonly sketchStep: string;
  readonly solutionId: string;
  readonly clockwiseHole: string | null;
}

function role(s: Source, i: number) {
  return s.space === "design" && s.id === roles[i] && s.representation === profileInputs[i];
}

export function isProfile(operation: string) {
  return ["solid.extrude-profile", "solid.cut-profile", "solid.revolve-profile"].includes(operation);
}

export function profilePorts(inputs: readonly Source[], axis: boolean) {
  if (inputs.length !== roles.length) return "unsupported";
  if (inputs.some((s, i) => s.bytes > profileLimits[i]!)) return "limit";
  if (!inputs.every(role)) return "unsupported";
  const count = inputs[0]!.references.length;
  if (count < 3 || count > 17 || inputs[1]!.references.length) return "unsupported";
  if (inputs[2]!.references.length !== (axis ? 3 : 0)) return "unsupported";
  return undefined;
}

function validExtent({ operation, parameters }: Recipe) {
  if (Object.keys(parameters).length !== 1) return false;
  if (operation === "solid.revolve-profile") {
    const angle = parameters["angleDeg"]!;
    return angle >= 0.01 && angle <= 360;
  }
  if (operation === "solid.cut-profile" && parameters["through"] === 1) return true;
  const distance = parameters["distanceMm"]!;
  return distance >= 0.01 && distance <= 1000;
}

export function profileAdmission(recipe: Recipe) {
  if (!validExtent(recipe)) return "unsupported";
  const { inputs, outputs, operation } = recipe;
  if (operation !== "solid.cut-profile") return profilePorts(inputs, operation === "solid.revolve-profile");
  const [stock, ...rest] = inputs;
  if (stock?.space !== "design" || stock.id !== outputs[0]?.id || stock.references.length !== 1) return "unsupported";
  return profilePorts(rest, false);
}

export function json(bytes: ArrayBuffer, compact = false): unknown {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    const value: unknown = JSON.parse(text);
    return !compact || JSON.stringify(value) === text ? value : undefined;
  } catch {
    return undefined;
  }
}

function binding(value: unknown): value is ProfileBinding {
  if (!fields(value, ["solveJson", "recipeSha256", "solutionSha256", "sketchStep", "solutionId", "clockwiseHole"])) return false;
  const { solveJson, recipeSha256, solutionSha256, sketchStep, solutionId, clockwiseHole } = value;
  return typeof solveJson === "string" && hash(recipeSha256) && hash(solutionSha256)
    && identifier(sketchStep) && identifier(solutionId) && (clockwiseHole === null || identifier(clockwiseHole));
}

function solveSignature(solve: Recipe) {
  const [input] = solve.inputs, [output] = solve.outputs;
  if (solve.operation !== "sketch.solve" || solve.version !== 1 || solve.toleranceMm < errorMm) return false;
  if (solve.inputs.length !== 1 || solve.outputs.length !== 1 || input!.space !== "design") return false;
  return input!.representation === sketchFormat && output!.representation === solutionFormat;
}

function compatible(solve: Recipe, binding: ProfileBinding, inputs: readonly Source[]) {
  if (!solveSignature(solve)) return false;
  const [input] = solve.inputs, [output] = solve.outputs;
  if (input!.id !== binding.sketchStep || output!.id !== binding.solutionId) return false;
  return input!.sha256 === inputs[0]!.sha256 && input!.bytes === inputs[0]!.bytes
    && binding.solutionSha256 === inputs[1]!.sha256 && Object.values(solve.parameters).every(inRange);
}

function fixed(value: unknown) {
  if (!fields(value, ["across", "up", "internal"])) return false;
  return value["across"] === false && value["up"] === false && value["internal"] === 0;
}

function coordinates(problem: Problem, points: unknown) {
  if (!Array.isArray(points) || points.length !== problem.slots.size) return;
  const xy = new Float64Array(problem.xy.length);
  const remaining = new Map(problem.slots);
  for (const entry of points) {
    if (!Array.isArray(entry) || entry.length !== 3) return;
    const [id, x, y] = entry;
    const index = remaining.get(id);
    if (index === undefined || ![x, y].every(inRange)) return;
    remaining.delete(id);
    xy.set([x, y], index);
  }
  return xy;
}

function radii(problem: Problem, rows: unknown, xy: Float64Array) {
  if (!Array.isArray(rows) || rows.length !== 1 || problem.rounds.size !== 1) return false;
  const row = rows[0];
  if (!Array.isArray(row) || row.length !== 2 || !inRange(row[1])) return false;
  const round = problem.rounds.get(row[0]);
  if (!round) return false;
  xy[round.radius] = row[1];
  return true;
}

function stationary(value: unknown) {
  return Array.isArray(value) && value.length === 2 && value.every(v => v === 0);
}

function fixedSolution(problem: Problem, value: unknown): value is Record<string, unknown> {
  const keys = ["points", "freedom", "displacement", "maxResidualMm"];
  if (problem.rounds.size) keys.push("radii");
  return fields(value, keys) && fixed(value["freedom"]) && stationary(value["displacement"]);
}

function solved(problem: Problem, value: unknown) {
  if (!fixedSolution(problem, value)) return;
  const xy = coordinates(problem, value["points"]);
  if (!xy || (problem.rounds.size && !radii(problem, value["radii"], xy))) return;
  // Recompute every residual and the differential rank; do not trust a claimed fixed solve.
  const residual = measure(problem, xy, 0);
  return residual !== undefined && residual === value["maxResidualMm"] ? xy : undefined;
}

export type SolvedProfile = Profile & { sketchStep: string; lines: NonNullable<Problem["sketch"]["lines"]> };
type Checked = SolvedProfile | Repair | "unsupported" | "limit";

async function readSolve(inputs: readonly Source[], bytes: ArrayBuffer) {
  const info = json(bytes, true);
  if (!binding(info)) return "unsupported";
  const solve = parseRecipe(info.solveJson);
  if (typeof solve === "string") return solve === "limit" ? "limit" : "unsupported";
  if (!compatible(solve, info, inputs)) return "unsupported";
  if (await sha256(new TextEncoder().encode(info.solveJson)) !== info.recipeSha256) return "unsupported";
  return { solve, circle: info.clockwiseHole };
}

function locate(inputs: readonly Source[], problem: Repair): Repair | "unsupported" {
  const port = inputs.find(s => s.references.includes(problem.reference));
  return port ? { ...problem, inputId: port.id } : "unsupported";
}

export type FixedSketch = { problem: Problem; xy: Float64Array; sketchStep: string; circle: string | null };

function resolve(inputs: readonly Source[], solve: Recipe, source: ArrayBuffer, solution: ArrayBuffer, circle: string | null) {
  const problem = decode(source, solve);
  if (typeof problem === "string") return problem;
  if ("reason" in problem) return locate(inputs, problem);
  if (problem.sketch.translation || problem.sketch.guides) return "unsupported";
  const xy = solved(problem, json(solution));
  if (!xy) return "unsupported";
  return { problem, xy, sketchStep: solve.inputs[0]!.id, circle };
}

/** Verify in the original sketch coordinates, before any occurrence placement. */
export async function readFixed(inputs: readonly Source[], sources: readonly Blob[]): Promise<FixedSketch | Repair | "unsupported" | "limit"> {
  if (sources.length !== 3 || sources.some((blob, i) => blob.size !== inputs[i]!.bytes)) return "unsupported";
  const receipt = await readSolve(inputs, await sources[2]!.arrayBuffer());
  if (typeof receipt === "string") return receipt;
  return resolve(inputs, receipt.solve, await sources[0]!.arrayBuffer(), await sources[1]!.arrayBuffer(), receipt.circle);
}

export function sectionWire(inputs: readonly Source[], { problem, xy, sketchStep, circle }: FixedSketch): Checked {
  const profile = wire(inputs[0]!, problem, xy, circle, inputs[2]!);
  if (typeof profile === "string" || "reason" in profile) return profile;
  return { ...profile, sketchStep, lines: problem.sketch.lines! };
}

/** The evaluator has verified the complete source list and its exact byte digests. */
export async function readProfile(recipe: Recipe, blobs: readonly Blob[]): Promise<Checked> {
  const refusal = profileAdmission(recipe);
  if (refusal) return refusal;
  const offset = recipe.operation === "solid.cut-profile" ? 1 : 0;
  const inputs = recipe.inputs.slice(offset);
  const fixed = await readFixed(inputs, blobs.slice(offset));
  if (typeof fixed === "string" || "reason" in fixed) return fixed;
  return sectionWire(inputs, fixed);
}
