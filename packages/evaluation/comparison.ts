import { decodeMesh, deviation, inspectMesh, type Mesh } from "../analysis/index.ts";
import { maxMeshBytes } from "../analysis/geometry.ts";
import { bindAdapter, type Adapter, type AdapterLimits } from "./adapter";
import { meshFormat } from "./manifold";
export { compareSolidResults, type SolidComparison, type SolidEvidence, type SolidReadback } from "./solid-comparison";
import {
  identifier, negotiate, sha256, signature, supports, type Evaluated, type Pins, type Recipe,
  type Result, type Signature, type Source,
} from "./protocol";

type Success = Extract<Result, { ok: true }>;
type Refused = Extract<Result, { ok: false }>;

export interface Comparison {
  /** Trusted adopted receipt, plus its original, byte-exact JSON. */
  readonly adopted: Success;
  readonly json: string;
  readonly sources: readonly Blob[];
  readonly pins: Pins;
  /** Additional operation signatures that the design needs from this provider. */
  readonly required: readonly Signature[];
  /** Host-verified matches for a named occurrence; never guess from proximity. */
  readonly resolve: (inputId: string, reference: string) => readonly string[];
  readonly maxVolumeChangeMm3: number;
}

function mapInput(source: Source, resolve: Comparison["resolve"], signal: AbortSignal) {
  const references = new Set<string>();
  for (const reference of source.references) {
    signal.throwIfAborted();
    const matches = resolve(source.id, reference);
    const target = matches[0];
    if (matches.length !== 1 || !identifier(target) || references.has(target)) {
      const reason = matches.length ? "ambiguous-reference" : "missing-reference";
      return { ok: false, reason, inputId: source.id, reference } as const;
    }
    references.add(target);
  }
  return { ok: true, input: { ...source, references: [...references] } } as const;
}

function mappedRecipe(recipe: Recipe, pins: Pins, resolve: Comparison["resolve"], signal: AbortSignal) {
  const inputs = [];
  for (const source of recipe.inputs) {
    const mapped = mapInput(source, resolve, signal);
    if (!mapped.ok) return mapped;
    inputs.push(mapped.input);
  }
  return { ok: true, json: JSON.stringify({ ...recipe, inputs, pins }) } as const;
}

function placedMesh(output: Evaluated) {
  return output.representation === meshFormat && output.space === "design" && output.units === "mm"
    && !("transform" in output);
}

async function checkOutput(output: Evaluated | undefined) {
  if (!output || !placedMesh(output) || output.bytes !== output.data.size) return "invalid-result";
  if (output.bytes > maxMeshBytes) return "limit";
  if (await sha256(await output.data.arrayBuffer()) !== output.sha256) return "stale";
  return undefined;
}

async function checkAdopted(result: Success, json: string) {
  const { recipe, recipeSha256 } = result.provenance;
  const parsed = negotiate(json, { pins: recipe.pins, operations: [signature(recipe)] });
  if (typeof parsed === "string" || JSON.stringify(parsed) !== JSON.stringify(recipe)) return "stale";
  if (await sha256(new TextEncoder().encode(json)) !== recipeSha256) return "stale";
  if (recipe.outputs.some(port => port.representation !== meshFormat)) return "unsupported";
  if (result.outputs.length !== recipe.outputs.length) return "invalid-result";
  for (const port of recipe.outputs) {
    const reason = await checkOutput(result.outputs.find(p => p.id === port.id));
    if (reason) return reason;
  }
  return undefined;
}

async function read(output: Evaluated) {
  return decodeMesh(new Uint8Array(await output.data.arrayBuffer()), 0);
}

function dimensions(mesh: Mesh) {
  const { components, defects, volumeMm3, volumeErrorMm3 } = inspectMesh(mesh);
  const faces = mesh.indices.length / 3;
  const bounds = [0, 1, 2].map(axis => {
    const values = mesh.points.map(point => point[axis]!);
    return { min: Math.min(...values), max: Math.max(...values) };
  });
  return {
    bounds, faces, components: components.length, defects: [...new Set(defects.map(d => d.kind))],
    volumeMm3, volumeErrorMm3, euler: defects.length ? null : mesh.points.length - faces / 2,
  };
}

async function difference(before: Evaluated, after: Evaluated, tolerance: number, maxVolume: number) {
  const a = await read(before), b = await read(after);
  const from = dimensions(a), to = dimensions(b);
  const forward = deviation(a, b), reverse = deviation(b, a);
  const lowerMm = Math.max(forward.lowerMm, reverse.lowerMm);
  const upperMm = Math.max(forward.upperMm, reverse.upperMm);
  const compatible = from.volumeMm3 !== null && to.volumeMm3 !== null && from.euler === to.euler
    && Math.abs(from.volumeMm3 - to.volumeMm3) + from.volumeErrorMm3! + to.volumeErrorMm3! <= maxVolume
    && upperMm <= tolerance;
  return { id: before.id, changed: before.sha256 !== after.sha256, from, to, lowerMm, upperMm, compatible };
}

type Change = Awaited<ReturnType<typeof difference>>;
interface Cost { adoptedBytes: number; candidateBytes: number; candidateMs: number }

export type ComparisonResult = Refused | {
  ok: true;
  compatible: boolean;
  adopted: Success["provenance"];
  candidate: Success;
  candidateJson: string;
  changes: readonly Change[];
  cost: Cost;
};

function size(result: Success) {
  return result.outputs.reduce((sum, port) => sum + port.bytes, 0);
}

/** A cold, isolated comparison. No access to the adopted evaluator, cache or undo stack. */
export async function compareCandidate(
  request: Comparison, adapter: Adapter, limits: AdapterLimits, grant: AbortSignal, cancel: AbortSignal,
): Promise<ComparisonResult> {
  if (grant.aborted) return { ok: false, reason: "withdrawn" };
  if (cancel.aborted) return { ok: false, reason: "cancelled" };
  const client = bindAdapter(adapter, limits, grant);
  const stop = () => client.cancel();
  cancel.addEventListener("abort", stop, { once: true });
  let result: ComparisonResult;
  try {
    const { resolve, ...data } = request;
    const snapshot = structuredClone(data);
    result = await compare({ ...snapshot, resolve }, client, AbortSignal.any([grant, cancel]));
  } catch {
    result = { ok: false, reason: "failed" };
  } finally {
    cancel.removeEventListener("abort", stop);
  }
  if (grant.aborted) return { ok: false, reason: "withdrawn" };
  if (cancel.aborted) return { ok: false, reason: "cancelled" };
  return result;
}

async function compare(
  request: Comparison, client: ReturnType<typeof bindAdapter>, signal: AbortSignal,
): Promise<ComparisonResult> {
  const { adopted, json, sources, required, pins, resolve, maxVolumeChangeMm3 } = request;
  if (!Number.isFinite(maxVolumeChangeMm3) || maxVolumeChangeMm3 < 0) return { ok: false, reason: "invalid-request" };
  const reason = await checkAdopted(adopted, json);
  if (reason) return { ok: false, reason };
  const { operations } = client.describe();
  if (!required.every(op => supports(operations, op))) return { ok: false, reason: "unsupported" };
  const mapped = mappedRecipe(adopted.provenance.recipe, pins, resolve, signal);
  if (!mapped.ok) return mapped;
  if (signal.aborted) return { ok: false, reason: "cancelled" };
  const start = performance.now();
  const candidate = await client.evaluate(mapped.json, sources);
  if (!candidate.ok) return candidate;
  const cost = { adoptedBytes: size(adopted), candidateBytes: size(candidate), candidateMs: performance.now() - start };
  return measure(adopted, candidate, mapped.json, cost, maxVolumeChangeMm3, signal);
}

async function measure(
  adopted: Success, candidate: Success, candidateJson: string,
  cost: Cost, maxVolumeChangeMm3: number, signal: AbortSignal,
): Promise<ComparisonResult> {
  const changes: Change[] = [];
  try {
    for (const after of candidate.outputs) {
      if (signal.aborted) return { ok: false, reason: "cancelled" };
      if (after.bytes > maxMeshBytes) return { ok: false, reason: "limit" };
      const before = adopted.outputs.find(output => output.id === after.id)!;
      changes.push(await difference(before, after, candidate.provenance.recipe.toleranceMm, maxVolumeChangeMm3));
    }
  } catch (error) {
    return { ok: false, reason: error instanceof RangeError ? "invalid-mesh" : "failed" };
  }
  return {
    ok: true, compatible: changes.every(change => change.compatible), adopted: adopted.provenance,
    candidate, candidateJson, changes, cost,
  };
}
