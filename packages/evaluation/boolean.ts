import type { Adapter, Session } from "./adapter";
import { placePointMm, sha256, type Failure, type Job, type Pins, type Reply, type Source } from "./protocol";

export const meshFormat = "mesh.xyz32.tri32.v1";
const operations = ["mesh.union", "mesh.difference", "mesh.intersection"];
export const booleanLimits = Object.freeze({ operandBytes: 65536, resultBytes: 262144, workingBytes: 32 * 1024 * 1024 });
const { operandBytes: inputLimit, resultBytes: outputLimit, workingBytes } = booleanLimits;

export interface MeshDomain {
  accepts(source: Source): boolean;
  check(bytes: Uint8Array, output: boolean): Failure | undefined;
  placementErrorMm: number;
}

/** Wall-clock stages inside one local bridge invocation, not the caller's end-to-end time. */
export interface BooleanTiming {
  readonly inputMs: number;
  readonly setupMs: number;
  readonly copyMs: number;
  readonly engineMs: number;
}

type Profile = { readonly inputMs: number; readonly setupMs: number; readonly observe: (timing: BooleanTiming) => void };

/** Shared protocol and bridge ABI, not a choice of geometry provider. */
export function booleanAdapter(pins: Pins, createWorker: () => Worker, domain?: MeshDomain): Adapter {
  return {
    description: {
      pins,
      operations: operations.map(operation => ({
        operation, version: 1, inputs: [meshFormat, meshFormat], outputs: [meshFormat],
      })),
    },
    requirements(recipe) {
      if (Object.keys(recipe.parameters).length || recipe.inputs.some(input => input.references.length)) return null;
      if (domain && !recipe.inputs.every(domain.accepts)) return null;
      if (recipe.inputs.some(input => input.bytes > inputLimit)) return "limit";
      return { errorMm: 0.001, workingBytes, outputBytes: outputLimit };
    },
    open() {
      return session(createWorker());
    },
  };
}

export type BooleanRequest = Omit<Job, "signal">;

function session(worker: Worker): Session {
  return {
    run({ id, recipeSha256, recipe, sources }) {
      return new Promise<Reply>((resolve, reject) => {
        worker.onmessage = event => resolve(event.data);
        worker.onmessageerror = worker.onerror = () => reject(new Error("Mesh worker failed"));
        worker.postMessage({ id, recipeSha256, recipe, sources } satisfies BooleanRequest);
      });
    },
    dispose() { worker.terminate(); },
  };
}

// Convert only the invocation's private readback, never a retained source.
function placeVertices(source: Source, view: DataView, count: number, domain?: MeshDomain) {
  for (let i = 0; i < count; i++) {
    const offset = 8 + 12 * i;
    const point = placePointMm(source, [
      view.getFloat32(offset, true), view.getFloat32(offset + 4, true), view.getFloat32(offset + 8, true),
    ]);
    if (domain && point.some(x => Math.abs(x - Math.fround(x)) > domain.placementErrorMm)) return false;
    point.forEach((value, axis) => view.setFloat32(offset + 4 * axis, value, true));
  }
  return true;
}

async function placed(source: Source, blob: Blob, domain?: MeshDomain): Promise<Uint8Array<ArrayBuffer> | Failure> {
  const buffer = await blob.arrayBuffer();
  if (buffer.byteLength < 8) return "invalid-mesh";
  const view = new DataView(buffer);
  const vertices = view.getUint32(0, true);
  const triangles = view.getUint32(4, true);
  if (vertices < 4 || triangles < 4 || 8 + 12 * (vertices + triangles) !== buffer.byteLength) return "invalid-mesh";
  if (source.space === "local" && !placeVertices(source, view, vertices, domain)) return "unsupported";
  const bytes = new Uint8Array(buffer);
  return domain?.check(bytes, false) ?? bytes;
}

// Private mesh ABI. No pointer crosses the worker boundary.
interface Bridge extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  _initialize(): void;
  operandA(): number;
  operandB(): number;
  resultMesh(): number;
  combine(op: number, a: number, b: number): number;
}

const errors: readonly Failure[] = [
  "invalid-mesh", "disjoint", "contact-only", "empty-result", "disconnected-result", "limit", "failed", "unsupported",
];

async function bridge(bytes: ArrayBuffer, expected: string): Promise<Bridge | undefined> {
  if (await sha256(bytes) !== expected) return;
  const module = await WebAssembly.compile(bytes);
  if (WebAssembly.Module.imports(module).length) return;
  const engine = new WebAssembly.Instance(module).exports as Bridge;
  if (engine.memory.buffer.byteLength !== workingBytes) return;
  engine._initialize();
  return engine;
}

function combine(engine: Bridge, op: number, a: Uint8Array, b: Uint8Array, domain?: MeshDomain, profile?: Profile): Blob | Failure {
  const now = profile ? () => performance.now() : () => 0;
  const start = now();
  const memory = new Uint8Array(engine.memory.buffer);
  memory.set(a, engine.operandA());
  memory.set(b, engine.operandB());
  const writing = now();
  const size = engine.combine(op, a.length, b.length);
  const completed = now();
  if (size <= 0) return errors[-size - 1] ?? "failed";
  if (size > outputLimit) return "limit";
  const bytes = new Uint8Array(engine.memory.buffer, engine.resultMesh(), size);
  const result = domain?.check(bytes, true) ?? new Blob([bytes]);
  if (profile) profile.observe({ inputMs: profile.inputMs, setupMs: profile.setupMs,
    copyMs: writing - start + (performance.now() - completed), engineMs: completed - writing });
  return result;
}

async function runLocal(
  { recipe, sources }: BooleanRequest, approved: Blob, op: number, domain?: MeshDomain, observe?: (timing: BooleanTiming) => void,
) {
  const now = observe ? () => performance.now() : () => 0;
  const start = now();
  const a = await placed(recipe.inputs[0]!, sources[0]!, domain);
  if (typeof a === "string") return a;
  const b = await placed(recipe.inputs[1]!, sources[1]!, domain);
  if (typeof b === "string") return b;
  const setup = now();
  const engine = await bridge(await approved.arrayBuffer(), recipe.pins.engine);
  if (!engine) return "unavailable";
  const profile = observe && { observe, inputMs: setup - start, setupMs: now() - setup };
  return combine(engine, op, a, b, domain, profile);
}

/** Worker-side entry for one negotiated request. Not a loader or authorization check. */
export async function runBoolean(
  request: BooleanRequest, approved: Blob, domain?: MeshDomain, observe?: (timing: BooleanTiming) => void,
): Promise<Reply> {
  const { id, recipeSha256, recipe, sources } = request;
  const fail = (reason: Failure): Reply => ({ id, recipeSha256, ok: false, reason });
  const op = operations.indexOf(recipe.operation) + 1;
  if (!op) return fail("unsupported");
  if (sources.some(source => source.size > inputLimit)) return fail("limit");
  const data = await runLocal(request, approved, op, domain, observe);
  if (typeof data === "string") return fail(data);
  return { id, recipeSha256, ok: true, outputs: [{ ...recipe.outputs[0]!, data }] };
}
