import type { Adapter } from "./adapter";
import { sha256, type Job, type Pins, type Recipe, type Reply, type Signature } from "./protocol";
import { buildSolid, type SolidKernel } from "./solid";

export type { SolidKernel };
export type SolidRequest = Omit<Job, "signal">;
export const brepFormat = "solid.occt.binary.v4";
export const stepFormat = "solid.step";
const bodyLimit = 256 * 1024;
const xyz = ["lengthMm", "widthMm", "heightMm"];
const bore = ["centerXMm", "centerYMm", "radiusMm", "depthMm"];

function operation(name: string, inputs: string[], parameters: string[], outputs = [brepFormat]) {
  return { signature: { operation: `solid.${name}`, version: 1, inputs, outputs }, parameters };
}

const definitions = [
  operation("extrude", [], xyz),
  operation("bracket", [], [...xyz, "thicknessMm", ...bore]),
  operation("enclosure", [], [...xyz, "wallMm"]),
  operation("import", [stepFormat], []),
  operation("holes", [brepFormat], [...bore, "count", "pitchMm"]),
  operation("difference", [brepFormat, brepFormat], []),
  operation("pair", [brepFormat, brepFormat], [], [brepFormat, brepFormat]),
];

function validRoles({ operation, inputs, outputs }: Recipe) {
  if (inputs.some(input => input.space !== "design")) return false;
  if (operation === "solid.holes") {
    return inputs[0]!.references.length === 1 && outputs[0]!.id === inputs[0]!.id;
  }
  if (inputs.some(input => input.references.length !== 0)) return false;
  if (operation === "solid.difference") return outputs[0]!.id === inputs[0]!.id;
  if (operation === "solid.pair") return outputs.every(out => inputs.some(input => input.id === out.id));
  return true;
}

function validParameters(recipe: Recipe) {
  const keys = definitions.find(d => d.signature.operation === recipe.operation)?.parameters;
  const p = recipe.parameters;
  if (!keys || keys.length !== Object.keys(p).length) return false;
  return keys.every(key => {
    const value = p[key];
    if (value === undefined || !Number.isFinite(value)) return false;
    if (key === "count") return Number.isInteger(value) && value >= 1 && value <= 16;
    if (key === "pitchMm") return p["count"] === 1 ? value === 0 : value >= 0.01 && value <= 1000;
    return value >= 0.01 && value <= 1000;
  });
}

/** One host-created disposable worker per operation. The SDK never loads a kernel. */
export function occtAdapter(pins: Pins, createWorker: () => Worker): Adapter {
  const operations: Signature[] = structuredClone(definitions.map(d => d.signature));
  return {
    description: { pins, operations },
    requirements(recipe) {
      if (!validParameters(recipe) || !validRoles(recipe)) return null;
      if (recipe.inputs.some(input => input.bytes > bodyLimit)) return "limit";
      return { workingBytes: 1024 ** 3, outputBytes: bodyLimit * recipe.outputs.length, errorMm: 0.001 };
    },
    open() {
      const worker = createWorker();
      return {
        run({ id, recipeSha256, recipe, sources }) {
          return new Promise<Reply>((resolve, reject) => {
            worker.onmessage = event => resolve(event.data);
            worker.onerror = worker.onmessageerror = () => reject(new Error("OCCT worker failed"));
            worker.postMessage({ id, recipeSha256, recipe, sources } satisfies SolidRequest);
          });
        },
        dispose() { worker.terminate(); },
      };
    },
  };
}

function serialize(kernel: SolidKernel, { recipe, id, recipeSha256 }: SolidRequest, bodies: Map<string, number>): Reply {
  const outputs = [];
  for (const port of recipe.outputs) {
    const shape = bodies.get(port.id);
    if (shape === undefined) return { id, recipeSha256, ok: false, reason: "failed" };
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
