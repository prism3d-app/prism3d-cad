import { inRange } from "./guide";
import { profileInputs, profileLimits, readFixed, sectionWire, type FixedSketch } from "./profile";
import { directedLine, leftDistance, sketchPoints, type Edge, type Point, type Profile } from "./profile-wire";
import { placePointMm, type Recipe, type Repair, type Source } from "./protocol";

const xy = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const xz = [1, 0, 0, 0, 0, -1, 0, 1, 0];
const ports = ["source", "solution", "binding"];

export function isSections(operation: string) {
  return operation === "solid.sweep-profile" || operation === "solid.loft-profiles";
}

function frame(s: Source, rotation: number[]) {
  if (s.space !== "local" || s.references.length) return false;
  const [a, b, c, x, d, e, f, y, g, h, i, z] = s.transform;
  return [x, y, z].every(inRange) && [a, b, c, d, e, f, g, h, i].every((v, j) => v === rotation[j]);
}

function selection(count: number, solution: Source, path: boolean) {
  if (path) return count === 3 && frame(solution, xz);
  return count >= 3 && count <= 16 && frame(solution, xy);
}

function role(inputs: readonly Source[], name: string) {
  if (!inputs.every((s, i) => s.id === `${name}/${ports[i]}` && s.representation === profileInputs[i])) return false;
  const [source, solution, binding] = inputs;
  if (source!.space !== "design" || binding!.space !== "design" || binding!.references.length) return false;
  return selection(source!.references.length, solution!, name === "path");
}

export function sectionsAdmission({ inputs, operation, parameters }: Recipe) {
  if (inputs.length !== 6 || Object.keys(parameters).length) return "unsupported";
  if (inputs.some((s, i) => s.bytes > profileLimits[i % 3]!)) return "limit";
  if (!inputs.every(s => s.units === "mm")) return "unsupported";
  const sweep = operation === "solid.sweep-profile";
  if (!role(inputs.slice(0, 3), sweep ? "section" : "start")) return "unsupported";
  if (!role(inputs.slice(3), sweep ? "path" : "end")) return "unsupported";
  return undefined;
}

function placed(frame: Source, point: Point) {
  const [x, y, z] = placePointMm(frame, [point.x, point.y, point.z]);
  return { x, y, z };
}

function section(inputs: readonly Source[], fixed: FixedSketch) {
  const result = sectionWire(inputs, fixed);
  if (typeof result === "string" || "reason" in result) return result;
  const edges = result.edges.map(({ id, start, end }) => ({
    id, start: placed(inputs[1]!, start), end: placed(inputs[1]!, end),
  }));
  return { edges, area: result.area };
}

export type Sections = { start: Profile; end: Profile; path?: Edge };
type Checked = Sections | Repair | "unsupported" | "limit";
const travel = (height: number) => height >= 0.01 && height <= 1000;

function sweep(start: Profile, inputs: readonly Source[], { problem, xy }: FixedSketch): Checked {
  if (problem.lines.size !== 1 || problem.slots.size !== 2) return "unsupported";
  const line = directedLine(inputs[0]!, problem, sketchPoints(problem, xy));
  if ("reason" in line) return line;
  const path = { id: line.id, start: placed(inputs[1]!, line.start), end: placed(inputs[1]!, line.end) };
  if (!normal(start, path)) return { inputId: inputs[0]!.id, reference: line.id, reason: "invalid-feature" };
  const lift = (p: Point) => ({ ...p, z: path.end.z });
  const edges = start.edges.map(e => ({ id: e.id, start: lift(e.start), end: lift(e.end) }));
  return { start, end: { area: start.area, edges }, path };
}

function normal(section: Profile, { start, end }: Edge) {
  if (start.z !== section.edges[0]!.start.z || start.x !== end.x || start.y !== end.y) return false;
  return travel(Math.abs(end.z - start.z)) && section.edges.every(e => leftDistance(e, start) >= 0.001);
}

// The authored correspondence fixes both the seam and direction. Never
// rotate a ring to look for a more convenient match.
function aligned(start: Profile, end: Profile) {
  if (start.edges.length !== end.edges.length) return false;
  const a = start.edges[0]!.start, b = end.edges[0]!.start;
  if (!travel(b.z - a.z)) return false;
  const scale = Math.sqrt(end.area / start.area);
  return start.edges.every(({ start: p }, i) => {
    const q = end.edges[i]!.start;
    return Math.hypot(q.x - b.x - scale * (p.x - a.x), q.y - b.y - scale * (p.y - a.y)) <= 1e-7;
  });
}

function pair(recipe: Recipe, first: FixedSketch, second: FixedSketch): Checked {
  if (first.sketchStep === second.sketchStep) return "unsupported";
  const start = section(recipe.inputs.slice(0, 3), first);
  if (typeof start === "string" || "reason" in start) return start;
  const inputs = recipe.inputs.slice(3);
  if (recipe.operation === "solid.sweep-profile") return sweep(start, inputs, second);
  const end = section(inputs, second);
  if (typeof end === "string" || "reason" in end) return end;
  return aligned(start, end) ? { start, end } : "unsupported";
}

async function fixed(inputs: readonly Source[], blobs: readonly Blob[]) {
  const solved = await readFixed(inputs, blobs);
  if (typeof solved === "string" || "reason" in solved) return solved;
  if (solved.circle !== null || solved.problem.rounds.size) return "unsupported" as const;
  return solved;
}

export async function readSections(recipe: Recipe, blobs: readonly Blob[]): Promise<Checked> {
  const refusal = sectionsAdmission(recipe);
  if (refusal) return refusal;
  const first = await fixed(recipe.inputs.slice(0, 3), blobs.slice(0, 3));
  if (typeof first === "string" || "reason" in first) return first;
  const second = await fixed(recipe.inputs.slice(3), blobs.slice(3));
  if (typeof second === "string" || "reason" in second) return second;
  return pair(recipe, first, second);
}
