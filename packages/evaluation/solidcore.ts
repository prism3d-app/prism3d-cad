import type { Adapter } from "./adapter";
import { sha256, signature, supports, type Pins, type Recipe, type Reply } from "./protocol";
import { bodyLimit, bore, solidSession, xyz, type SolidRequest } from "./solid-worker";

export type { SolidRequest };
export const brepFormat = "solid.solidcore.binary.v1";
const operations = [
  { operation: "solid.bracket", version: 1, inputs: [], outputs: [brepFormat] },
  { operation: "solid.holes", version: 1, inputs: [brepFormat], outputs: [brepFormat] },
];
const bracket = [...xyz, "thicknessMm", ...bore];
const margin = 0.001;

function supported(recipe: Recipe) {
  if (!supports(operations, signature(recipe))) return false;
  const { parameters: p, inputs, outputs } = recipe;
  const stock = inputs[0];
  const keys = stock ? bore : bracket;
  if (Object.keys(p).length !== keys.length + (stock ? 2 : 0)) return false;
  if (!keys.every(key => p[key]! >= 0.01 && p[key]! <= 1000)) return false;
  if (stock) {
    return stock.space === "design" && stock.references.length === 1 && stock.id === outputs[0]!.id
      && p["count"] === 1 && p["pitchMm"] === 0;
  }
  const t = p["thicknessMm"]!, x = p["centerXMm"]!, y = p["centerYMm"]!;
  const clearance = Math.min(x - t, p["lengthMm"]! - x, y, p["widthMm"]! - y) - p["radiusMm"]!;
  return clearance >= margin && p["heightMm"]! - t >= margin
    && (p["depthMm"] === t || t - p["depthMm"]! >= margin);
}

export function solidcoreAdapter(pins: Pins, createWorker: () => Worker): Adapter {
  return {
    description: { pins, operations: structuredClone(operations) },
    requirements(recipe) {
      if (!supported(recipe)) return null;
      if (recipe.inputs.some(input => input.bytes > bodyLimit)) return "limit";
      return { workingBytes: 1024 ** 3, outputBytes: bodyLimit, errorMm: margin };
    },
    open: () => solidSession(createWorker()),
  };
}

/** Build-specific ABI of the reviewed Rust bridge, inside one disposable worker. */
export interface SolidcoreKernel {
  memory: WebAssembly.Memory;
  bracket(...parameters: number[]): bigint;
  reserve(size: number): number;
  holes(...parameters: number[]): bigint;
}

async function build(kernel: SolidcoreKernel, { recipe, sources }: SolidRequest) {
  const args = (keys: string[]) => keys.map(key => recipe.parameters[key]!);
  if (!sources.length) return kernel.bracket(...args(bracket));
  const bytes = new Uint8Array(await sources[0]!.arrayBuffer());
  const offset = kernel.reserve(bytes.length);
  if (!offset) throw new Error("No stock buffer");
  new Uint8Array(kernel.memory.buffer, offset, bytes.length).set(bytes);
  return kernel.holes(...args(bore));
}

/** The host supplies a trusted instantiator, not an engine-selected loader. */
export async function runSolidcore(
  request: SolidRequest, wasm: ArrayBuffer, open: (bytes: ArrayBuffer) => Promise<SolidcoreKernel>,
): Promise<Reply> {
  const { id, recipeSha256, recipe, sources } = request;
  const refusal = { id, recipeSha256, ok: false } as const;
  try {
    if (!supported(recipe) || sources.length !== recipe.inputs.length) return { ...refusal, reason: "unsupported" };
    const stock = recipe.inputs[0];
    const reference = stock?.references[0];
    if (stock && reference !== "stock/top") {
      return { ...refusal, reason: "missing-reference", inputId: stock.id, reference: reference! };
    }
    if (sources.some(source => source.size > bodyLimit)) return { ...refusal, reason: "limit" };
    if (await sha256(wasm) !== recipe.pins.engine) return { ...refusal, reason: "unavailable" };
    const kernel = await open(wasm);
    const packed = await build(kernel, request);
    if (stock && packed === 3n) return { ...refusal, reason: "unsupported" };
    if (stock && (packed === 1n || packed === 2n || packed === 4n)) {
      const reason = packed === 1n ? "missing-reference" : packed === 2n ? "ambiguous-reference" : "invalid-feature";
      return { ...refusal, reason, inputId: stock.id, reference: "stock/top" };
    }
    const size = Number(packed >> 32n), pointer = Number(packed & 0xffffffffn);
    if (size > bodyLimit) return { ...refusal, reason: "limit" };
    if (size <= 0 || !pointer) return { ...refusal, reason: "failed" };
    const data = new Blob([new Uint8Array(kernel.memory.buffer, pointer, size)]);
    return { id, recipeSha256, ok: true, outputs: [{ ...recipe.outputs[0]!, data }] };
  } catch {
    return { ...refusal, reason: "failed" };
  }
}
