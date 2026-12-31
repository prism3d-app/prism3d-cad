import { brepFormat as occt } from "./occt";
import { brepFormat as solidcore } from "./solidcore";
import { bodyLimit, bore, xyz } from "./solid-worker";
import {
  hash, identifier, negotiate, positive, positiveInteger, sha256, validPins,
  type Evaluated, type Invocation, type Pins, type Recipe, type Result,
} from "./protocol";

type Success = Extract<Result, { ok: true }>;
const dimensions = ["length", "width", "height", "x", "y", "radius", "depth", "floor"] as const;
type Measurements = Readonly<Record<typeof dimensions[number] | "volumeMm3" | "faces", number>>;
type Datum = "bore/axis" | "stock/top";

/** Supplied by the host's independent reader, not by a saved document.
 * The reader checks the origin, planar stock and single vertical cylinder. */
export interface SolidReadback extends Invocation {
  readonly readerSha256: string;
  readonly outputId: string;
  readonly outputSha256: string;
  readonly bytes: number;
  readonly space: "design";
  readonly units: "mm";
  readonly approach: "-Z";
  readonly validSingleSolid: boolean;
  readonly measurements: Measurements;
  readonly errorMm: number;
  readonly volumeErrorMm3: number;
  readonly matches: Readonly<Partial<Record<Datum, readonly string[]>>>;
}

export interface SolidEvidence {
  readonly json: string;
  readonly receipt: Success;
  readonly pins: Pins;
  readonly representation: typeof occt | typeof solidcore;
  readonly readerSha256: string;
  readonly elapsedMs: number;
  readonly readback: SolidReadback | null;
  /** Independently reconstructed, verified origin-based rectangular blank. */
  readonly stock: null | {
    readonly data: Blob;
    readonly revisionSha256: string;
    readonly lengthMm: number;
    readonly widthMm: number;
    readonly heightMm: number;
  };
}

export interface SolidComparison {
  readonly adopted: SolidEvidence;
  readonly candidate: SolidEvidence;
  readonly maxVolumeChangeMm3: number;
}

function nonnegative(value: number) {
  return Number.isFinite(value) && value >= 0;
}

function signature(format: string, holes: boolean) {
  return { operation: holes ? "solid.holes" : "solid.bracket", version: 1,
    inputs: holes ? [format] : [], outputs: [format] };
}

function parameters(recipe: Recipe) {
  const p = recipe.parameters;
  const holes = recipe.operation === "solid.holes";
  const keys = holes ? bore : [...xyz, "thicknessMm", ...bore];
  if (Object.keys(p).length !== keys.length + (holes ? 2 : 0)) return false;
  if (holes && (p["count"] !== 1 || p["pitchMm"] !== 0)) return false;
  return keys.every(k => p[k]! >= 0.01 && p[k]! <= 1000);
}

async function bytesMatch(data: Blob, port: { bytes: number; sha256: string }) {
  return data instanceof Blob && data.size === port.bytes && positiveInteger(port.bytes) &&
    await sha256(await data.arrayBuffer()) === port.sha256;
}

function rectangularStock(recipe: Recipe) {
  const source = recipe.inputs[0]!;
  return source.id === recipe.outputs[0]!.id && source.space === "design" &&
    source.references.length === 1 && source.references[0] === "stock/top";
}

function validStock(stock: NonNullable<SolidEvidence["stock"]>) {
  return hash(stock.revisionSha256) && [stock.lengthMm, stock.widthMm, stock.heightMm].every(positive);
}

async function input(recipe: Recipe, stock: SolidEvidence["stock"]) {
  const source = recipe.inputs[0];
  if (!source) return stock === null ? undefined : "invalid-request";
  if (!stock) return "missing-input";
  if (!rectangularStock(recipe)) return "unsupported";
  if (!validStock(stock)) return "invalid-request";
  if (source.bytes > bodyLimit) return "limit";
  return await bytesMatch(stock.data, source) ? undefined : "source-mismatch";
}

function binding(side: SolidEvidence, port: Evaluated, read: SolidReadback) {
  const { id, recipeSha256 } = side.receipt.provenance;
  return read.id === id && read.recipeSha256 === recipeSha256 && read.readerSha256 === side.readerSha256 &&
    read.outputId === port.id && read.outputSha256 === port.sha256 && read.bytes === port.bytes;
}

function measured(read: SolidReadback) {
  const m = read.measurements;
  return positiveInteger(m.faces) && positive(m.volumeMm3) && dimensions.every(k => Number.isFinite(m[k])) &&
    nonnegative(read.errorMm) && nonnegative(read.volumeErrorMm3);
}

function placed(value: Evaluated | SolidReadback) {
  return value.space === "design" && value.units === "mm" && !("transform" in value);
}

async function output(side: SolidEvidence, recipe: Recipe) {
  const { receipt, readback } = side;
  const port = receipt.outputs.find(o => o.id === recipe.outputs[0]!.id);
  if (receipt.outputs.length !== 1 || !port || port.representation !== side.representation) return "invalid-result";
  if (!placed(port)) return "invalid-result";
  if (port.bytes > bodyLimit) return "limit";
  if (!await bytesMatch(port.data, port)) return "stale";
  if (!readback) return "inconclusive";
  if (!binding(side, port, readback)) return "stale";
  if (!placed(readback) || readback.approach !== "-Z") return "unsupported";
  return measured(readback) ? undefined : "invalid-result";
}

function contract({ pins, representation, receipt, json }: SolidEvidence) {
  if (!receipt.ok || !identifier(receipt.provenance.id) || "reusedFrom" in receipt.provenance) return "invalid-result";
  const operations = [signature(representation, false), signature(representation, true)];
  const recipe = negotiate(json, { pins, operations });
  if (typeof recipe === "string") return recipe;
  if (recipe.toleranceMm < 0.001 || !parameters(recipe)) return "unsupported";
  if (JSON.stringify(recipe) !== JSON.stringify(receipt.provenance.recipe)) return "stale";
  return recipe;
}

async function verify(side: SolidEvidence) {
  const { pins, receipt, json } = side;
  if (!validPins(pins) || !hash(side.readerSha256) || !nonnegative(side.elapsedMs)) return "invalid-request";
  const recipe = contract(side);
  if (typeof recipe === "string") return recipe;
  if (await sha256(new TextEncoder().encode(json)) !== receipt.provenance.recipeSha256) return "stale";
  return await input(recipe, side.stock) ?? await output(side, recipe);
}

function sameStock(a: SolidEvidence["stock"], b: SolidEvidence["stock"]) {
  if (!a || !b) return a === b;
  return a.revisionSha256 === b.revisionSha256 && a.lengthMm === b.lengthMm &&
    a.widthMm === b.widthMm && a.heightMm === b.heightMm;
}

function sameIntent(a: Recipe, b: Recipe) {
  return a.operation === b.operation && a.toleranceMm === b.toleranceMm && a.outputs[0]!.id === b.outputs[0]!.id &&
    Object.entries(a.parameters).every(([key, value]) => b.parameters[key] === value);
}

function blankSize(p: Recipe["parameters"], stock: SolidEvidence["stock"]) {
  if (stock) {
    const { lengthMm: length, widthMm: width, heightMm: height } = stock;
    return { length, width, height, top: height, left: 0, faces: 6, volume: length * width * height };
  }
  const length = p["lengthMm"]!, width = p["widthMm"]!, height = p["heightMm"]!, top = p["thicknessMm"]!;
  if (height - top < 0.001) return;
  return { length, width, height, top, left: top, faces: 8, volume: width * top * (length + height - top) };
}

function expected(recipe: Recipe, stock: SolidEvidence["stock"]): Measurements | undefined {
  const p = recipe.parameters, blank = blankSize(p, stock);
  if (!blank) return;
  const { length, width, height, top, left } = blank;
  const x = p["centerXMm"]!, y = p["centerYMm"]!, radius = p["radiusMm"]!, depth = p["depthMm"]!;
  const floor = top - depth;
  const clearance = Math.min(x - left, length - x, y, width - y) - radius;
  if (clearance < 0.001 || (floor !== 0 && floor < 0.001)) return;
  const volumeMm3 = blank.volume - Math.PI * radius ** 2 * depth;
  if (!positive(volumeMm3)) return;
  return { length, width, height, x, y, radius, depth, floor, volumeMm3, faces: blank.faces + (floor ? 2 : 1) };
}

function lineage(read: SolidReadback, required: Datum[]) {
  const seen = new Set<string>();
  for (const name of required) {
    const matches = read.matches[name];
    if (!matches?.length) return "missing-reference";
    const first = matches[0];
    if (!Array.isArray(matches) || matches.length !== 1 || !identifier(first) || seen.has(first)) {
      return "ambiguous-reference";
    }
    seen.add(first);
  }
  return undefined;
}

// Check against the design and against the other reader. An interval
// straddling the threshold cannot establish compatibility.
function interval(expected: number, a: number, b: number, ea: number, eb: number, limit: number) {
  const from = Math.abs(a - expected), to = Math.abs(b - expected), delta = Math.abs(b - a);
  const upper = Math.max(from + ea, to + eb, delta + ea + eb);
  const lower = Math.max(0, from - ea, to - eb, delta - ea - eb);
  return { expected, adopted: a, candidate: b, delta, lower, upper, limit };
}

function summarize(side: SolidEvidence) {
  const { id, recipeSha256 } = side.receipt.provenance;
  const { outputSha256, bytes, matches, measurements, validSingleSolid } = side.readback!;
  return {
    id, recipeSha256, representation: side.representation, pins: side.pins, readerSha256: side.readerSha256,
    outputSha256, bytes, elapsedMs: side.elapsedMs, matches, faces: measurements.faces, validSingleSolid,
  };
}

function assess(request: SolidComparison, recipe: Recipe, control: Measurements) {
  const a = request.adopted.readback!, b = request.candidate.readback!;
  const checks = dimensions.map(key => ({
    key, ...interval(control[key], a.measurements[key], b.measurements[key], a.errorMm, b.errorMm, recipe.toleranceMm),
  }));
  const volume = interval(control.volumeMm3, a.measurements.volumeMm3, b.measurements.volumeMm3,
    a.volumeErrorMm3, b.volumeErrorMm3, request.maxVolumeChangeMm3);
  const all = [...checks, volume];
  const topology = [a, b].every(r => r.validSingleSolid === true && r.measurements.faces === control.faces);
  const mismatch = !topology || all.some(c => c.lower > c.limit);
  const compatible = topology && all.every(c => c.upper <= c.limit);
  return {
    ok: true, compatible, status: mismatch ? "different" : compatible ? "within-limits" : "inconclusive",
    outputId: recipe.outputs[0]!.id, expectedFaces: control.faces, dimensionsMm: checks, volumeMm3: volume,
    adopted: summarize(request.adopted), candidate: summarize(request.candidate),
  } as const;
}

function compare(request: SolidComparison) {
  const { adopted, candidate } = request;
  const a = adopted.receipt.provenance, b = candidate.receipt.provenance;
  if (a.recipe.pins.engine === b.recipe.pins.engine) return "unavailable";
  if (a.id === b.id || !sameStock(adopted.stock, candidate.stock)) return "stale";
  if (!sameIntent(a.recipe, b.recipe)) return "unsupported";
  const required: Datum[] = adopted.stock ? ["stock/top", "bore/axis"] : ["bore/axis"];
  const reason = lineage(adopted.readback!, required) ?? lineage(candidate.readback!, required);
  if (reason) return reason;
  const control = expected(a.recipe, adopted.stock);
  return control ? assess(request, a.recipe, control) : "unsupported";
}

async function checked(request: SolidComparison) {
  const { adopted, candidate, maxVolumeChangeMm3 } = request;
  if (!nonnegative(maxVolumeChangeMm3)) return "invalid-request";
  const formats = new Set([adopted.representation, candidate.representation]);
  if (!formats.has(occt) || !formats.has(solidcore)) return "unsupported";
  return await verify(adopted) ?? await verify(candidate) ?? compare(request);
}

/** Compare two cold results, without loading a kernel or adopting either. */
export async function compareSolidResults(request: SolidComparison, grant: AbortSignal, cancel: AbortSignal) {
  const stopped = () => grant.aborted ? "withdrawn" : cancel.aborted ? "cancelled" : undefined;
  try {
    const result = stopped() ?? await checked(structuredClone(request));
    const outcome = stopped() ?? result;
    return typeof outcome === "string" ? { ok: false, reason: outcome } as const : outcome;
  } catch {
    return { ok: false, reason: stopped() ?? "invalid-result" } as const;
  }
}
