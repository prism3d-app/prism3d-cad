import { bindAdapter } from "@prism3d/cad/adapter";
import type { Pins, Recipe } from "@prism3d/cad";
import { planeGcsAdapter, sketchFormat, sketchReferences, solutionFormat, type Sketch, type SolvedSketch } from "@prism3d/cad/planegcs";

async function digest(source: Blob) {
  const hash = await crypto.subtle.digest("SHA-256", await source.arrayBuffer());
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

function binding(pins: Pins) {
  const grant = new AbortController();
  let interrupt: "cancel" | "withdraw" | undefined;
  let opened = 0;
  const adapter = planeGcsAdapter(pins, () => {
    opened++;
    const action = interrupt;
    const worker = new Worker(action ? "/sketch-worker.js?interrupt" : "/sketch-worker.js", { type: "module" });
    if (action) worker.addEventListener("message", event => {
      if (event.data !== "loaded") return;
      event.stopImmediatePropagation();
      if (action === "cancel") client.cancel();
      else grant.abort();
    });
    return worker;
  });
  const client = bindAdapter(adapter, {
    maxInputBytes: 32768, maxOutputBytes: 8192, maxWorkingBytes: 33554432, timeoutMs: 10000,
  }, grant.signal);
  async function solve(sketch: Sketch, parameters: Recipe["parameters"], stop?: typeof interrupt, padding = "") {
    interrupt = stop;
    const source = new Blob([JSON.stringify(sketch), padding]);
    const references = sketchReferences(sketch);
    const sha256 = await digest(source);
    const recipe: Recipe = {
      protocol: 1, operation: "sketch.solve", version: 1, pins, parameters, toleranceMm: 1e-7,
      inputs: [{
        id: "profile", representation: sketchFormat, space: "design", units: "mm", references,
        bytes: source.size, sha256,
      }],
      outputs: [{ id: "solved", representation: solutionFormat }],
    };
    const start = performance.now();
    const result = await client.evaluate(JSON.stringify(recipe), [source]);
    const elapsedMs = performance.now() - start;
    if (await digest(source) !== sha256) throw new Error("Changed source");
    if (!result.ok) return { result, opened };
    const output = result.outputs.find(port => port.id === "solved");
    if (!output || output.sha256 !== await digest(output.data)) throw new Error("Invalid solution");
    const solution: SolvedSketch = JSON.parse(await output.data.text());
    return {
      result: { ok: true, solution } as const, opened, elapsedMs,
      inputBytes: source.size, outputBytes: output.bytes, sourceSha256: sha256, outputSha256: output.sha256,
      recipeSha256: result.provenance.recipeSha256,
    };
  }
  return solve;
}

export function consumer(pins: Pins) {
  const solve = binding(pins);
  return async (sketch: Sketch, parameters: Recipe["parameters"]) => (await solve(sketch, parameters)).result;
}

/** Exercise a single solver build. Only this offline test host controls interruption. */
export async function recovery(pins: Pins, sketch: Sketch, parameters: Recipe["parameters"]) {
  const solve = binding(pins);
  const cold = await solve(sketch, parameters);
  // JSON whitespace keeps the same valid sketch while exceeding the byte cap.
  const limit = await solve(sketch, parameters, undefined, " ".repeat(32769));
  const cancelled = await solve(sketch, parameters, "cancel");
  const withdrawn = await solve(sketch, parameters, "withdraw");
  const revoked = await solve(sketch, parameters);
  const retry = await binding(pins)(sketch, parameters);
  return { cold, limit, cancelled, withdrawn, revoked, retry };
}
