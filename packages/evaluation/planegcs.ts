import type { Adapter, Session } from "./adapter";
import { sha256, type Job, type Pins, type Reply } from "./protocol";
import { decode, errorMm, inRange, type Problem, type SolvedSketch } from "./sketch";

export type { Sketch, SolvedSketch } from "./sketch";
export type SketchRequest = Omit<Job, "signal">;
export const sketchFormat = "sketch.constraints.v1";
export const solutionFormat = "sketch.solution.v1";
const operation = "sketch.solve";
const inputLimit = 32768;
const outputBytes = 8192;
const workingBytes = 32 * 1024 * 1024;

function session(worker: Worker): Session {
  return {
    run({ id, recipeSha256, recipe, sources }) {
      return new Promise<Reply>((resolve, reject) => {
        worker.onmessage = event => resolve(event.data);
        worker.onmessageerror = worker.onerror = () => reject(new Error("PlaneGCS worker failed"));
        worker.postMessage({ id, recipeSha256, recipe, sources } satisfies SketchRequest);
      });
    },
    dispose() { worker.terminate(); },
  };
}

/** The host owns the worker script and the verified engine bytes. */
export function planeGcsAdapter(pins: Pins, createWorker: () => Worker): Adapter {
  return {
    description: { pins, operations: [{ operation, version: 1, inputs: [sketchFormat], outputs: [solutionFormat] }] },
    requirements(recipe) {
      const input = recipe.inputs[0]!;
      if (input.bytes > inputLimit || input.references.length > 81) return "limit";
      if (input.space !== "design" || !Object.values(recipe.parameters).every(inRange)) return null;
      return { errorMm, outputBytes, workingBytes };
    },
    open: () => session(createWorker()),
  };
}

// Private ABI of engines/planegcs/axial.cpp; never expose memory or handles.
interface Bridge extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  _initialize(): void;
  coordinates(): number;
  equations(): number;
  tags(): number;
  solve(count: number, size: number): number;
}

async function bridge(approved: Blob, expected: string) {
  const bytes = await approved.arrayBuffer();
  if (await sha256(bytes) !== expected) return;
  const module = await WebAssembly.compile(bytes);
  if (WebAssembly.Module.imports(module).length) return;
  const engine = new WebAssembly.Instance(module).exports as Bridge;
  if (engine.memory.buffer.byteLength !== workingBytes) return;
  engine._initialize();
  return engine;
}

// Every connected group of scalar differences has one freedom unless tied
// to the datum. Independent of starting coordinates and redundant equations.
function degrees({ sketch, rows }: Problem) {
  const groups = Array.from({ length: sketch.points.length * 2 }, (_, index) => index);
  for (const [to, from] of rows) {
    const a = groups[to]!, b = groups[from] ?? -1;
    const merged = Math.min(a, b);
    for (const [i, group] of groups.entries()) {
      if (group === a || group === b) groups[i] = merged;
    }
  }
  return new Set(groups.filter(group => group !== -1)).size;
}

function position({ sketch, rows }: Problem, dof: number) {
  const pinned = (axis: number) => rows.findIndex(([to, from]) => from === -1 && to % 2 === axis);
  const x = pinned(0), y = pinned(1);
  const across = x < 0, up = y < 0;
  const internal = dof - Number(across) - Number(up);
  const freedom = { across, up, internal };
  if (!sketch.translation) return { freedom, displacement: [0, 0] as const };
  const [id, mode, dx, dy] = sketch.translation;
  const displacement = [across ? dx : 0, up ? dy : 0] as const;
  if (mode === "exact") {
    if (dx !== displacement[0]) return { conflict: [id, sketch.constraints[x]![0]] };
    if (dy !== displacement[1]) return { conflict: [id, sketch.constraints[y]![0]] };
  }
  return { freedom, displacement };
}

function solution(problem: Problem, xy: Float64Array, dof: number): SolvedSketch | { conflict: string[] } | undefined {
  if (dof !== degrees(problem)) return;
  const motion = position(problem, dof);
  if (motion.conflict) return { conflict: motion.conflict };
  for (let i = 0; i < xy.length; i++) xy[i] = xy[i]! + motion.displacement[i % 2]!;
  if (!xy.every(inRange)) return;
  const residuals = problem.rows.map(([to, from, value]) => Math.abs(xy[to]! - (xy[from] ?? 0) - value));
  const maxResidualMm = Math.max(...residuals);
  if (maxResidualMm > errorMm) return;
  return {
    ...motion, maxResidualMm,
    points: problem.sketch.points.map(([id], i) => [id, xy[i * 2]!, xy[i * 2 + 1]!]),
  };
}

function solve(engine: Bridge, problem: Problem) {
  const { sketch, rows } = problem;
  const memory = engine.memory.buffer;
  const xy = new Float64Array(memory, engine.coordinates(), 2 * sketch.points.length);
  xy.set(sketch.points.flatMap(([, x, y]) => [x, y]));
  new Float64Array(memory, engine.equations(), 3 * rows.length).set(rows.flat());
  const result = engine.solve(xy.length, rows.length);
  if (result >= 0) return solution(problem, xy, result);
  if (-result > rows.length) return;
  const tags = new Float64Array(memory, engine.tags(), -result);
  if (!tags.every(tag => Number.isInteger(tag) && tag > 0 && tag <= rows.length)) return;
  return { conflict: Array.from(new Set(tags), tag => sketch.constraints[tag - 1]![0]) };
}

function reply({ id, recipeSha256, recipe }: SketchRequest, result: ReturnType<typeof solve>): Reply {
  const refusal = { id, recipeSha256, ok: false } as const;
  if (!result) return { ...refusal, reason: "failed" };
  if ("conflict" in result) {
    return { ...refusal, reason: "constraint-conflict", inputId: recipe.inputs[0]!.id, references: result.conflict };
  }
  const data = new Blob([JSON.stringify(result)]);
  if (data.size > outputBytes) return { ...refusal, reason: "limit" };
  return { id, recipeSha256, ok: true, outputs: [{ ...recipe.outputs[0]!, data }] };
}

/** One already negotiated invocation inside a disposable host worker. */
export async function runPlaneGcs(request: SketchRequest, approved: Blob): Promise<Reply> {
  const { id, recipeSha256, recipe, sources } = request;
  const refusal = { id, recipeSha256, ok: false } as const;
  if (recipe.operation !== operation || recipe.version !== 1) return { ...refusal, reason: "unsupported" };
  const source = sources[0]!;
  if (source.size > inputLimit) return { ...refusal, reason: "limit" };
  const problem = decode(await source.arrayBuffer(), recipe);
  if (typeof problem === "string") return { ...refusal, reason: problem };
  if ("reason" in problem) return { ...refusal, ...problem };
  const engine = await bridge(approved, recipe.pins.engine);
  if (!engine) return { ...refusal, reason: "unavailable" };
  return reply(request, solve(engine, problem));
}
