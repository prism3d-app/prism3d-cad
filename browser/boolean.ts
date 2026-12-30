import type { Pins, Placement, Recipe, Result, Source } from "@prism3d/cad";
import { bindAdapter } from "@prism3d/cad/adapter";
import { manifoldAdapter, meshFormat } from "@prism3d/cad/manifold";
import { clipper2Adapter } from "@prism3d/cad/clipper2";

async function digest(blob: Blob) {
  const hash = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function source(id: string, blob: Blob, placement: Placement): Promise<Source> {
  return {
    id, ...placement, representation: meshFormat, bytes: blob.size, sha256: await digest(blob), references: [],
  };
}

interface Example {
  operation: string;
  stockId?: string;
  part: Uint8Array<ArrayBuffer>;
  tool: Uint8Array<ArrayBuffer>;
  placement: Placement;
}

function workerForFixture(loaded: () => void) {
  const worker = new Worker("/boolean-worker.js", { type: "module" });
  worker.addEventListener("message", event => {
    if (event.data !== "loaded") return;
    event.stopImmediatePropagation();
    loaded();
  });
  return worker;
}

function recovery(refused: Result, interrupted: Result, retry: Result) {
  return {
    cancelled: !interrupted.ok && interrupted.reason === "cancelled",
    refusedOverBudget: !refused.ok && refused.reason === "limit",
    retried: retry.ok,
  };
}

export async function exercise(
  pins: Pins, { operation, part, tool, placement, stockId = "stock" }: Example, provider: "manifold" | "clipper2",
) {
  const stock = new Blob([part]);
  const cutter = new Blob([tool]);
  const stockInput = await source(stockId, stock, { space: "design", units: "mm" });
  const cutterInput = await source("tool", cutter, placement);
  const recipe: Recipe = {
    protocol: 1, version: 1, pins, operation: `mesh.${operation}`, parameters: {}, toleranceMm: 0.001,
    inputs: [stockInput, cutterInput], outputs: [{ id: "part", representation: meshFormat }],
  };
  const limits = { maxInputBytes: 131072, maxOutputBytes: 262144, maxWorkingBytes: 33554432, timeoutMs: 10000 };
  const grant = new AbortController();
  let cancelOnLoad = false;
  const create = provider === "clipper2" ? clipper2Adapter : manifoldAdapter;
  const adapter = create(pins, () => workerForFixture(() => {
    if (cancelOnLoad) client.cancel();
  }));
  const client = bindAdapter(adapter, limits, grant.signal);
  const json = JSON.stringify(recipe);
  const evaluate = () => client.evaluate(json, [stock, cutter]);
  const tooLarge = new Blob([new Uint8Array(65537)]);
  const oversized = await source(stockId, tooLarge, { space: "design", units: "mm" });
  const oversizedRecipe = JSON.stringify({ ...recipe, inputs: [oversized, cutterInput] });
  const refused = await client.evaluate(oversizedRecipe, [tooLarge, cutter]);
  cancelOnLoad = true;
  const interrupted = await evaluate();
  cancelOnLoad = false;
  const start = performance.now();
  const result = await evaluate();
  const elapsedMs = performance.now() - start;
  const unchanged = await digest(stock) === stockInput.sha256 && await digest(cutter) === cutterInput.sha256;
  if (!result.ok) return { reason: result.reason, unchanged };
  const output = result.outputs.find(port => port.id === "part");
  if (!output || output.units !== "mm" || output.space !== "design") throw new Error("Wrong Boolean output");
  return {
    bytes: Array.from(new Uint8Array(await output.data.arrayBuffer())), elapsedMs, unchanged,
    recovery: recovery(refused, interrupted, result),
  };
}
