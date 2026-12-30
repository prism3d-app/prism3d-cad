import { bindAdapter } from "@prism3d/cad/adapter";
import type { Pins, Recipe } from "@prism3d/cad";
import { planeGcsAdapter, sketchFormat, solutionFormat, type Sketch, type SolvedSketch } from "@prism3d/cad/planegcs";

async function digest(source: Blob) {
  const hash = await crypto.subtle.digest("SHA-256", await source.arrayBuffer());
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function consumer(pins: Pins) {
  const grant = new AbortController();
  const adapter = planeGcsAdapter(pins, () => new Worker("/sketch-worker.js", { type: "module" }));
  const client = bindAdapter(adapter, {
    maxInputBytes: 32768, maxOutputBytes: 8192, maxWorkingBytes: 33554432, timeoutMs: 10000,
  }, grant.signal);
  return async (sketch: Sketch, parameters: Recipe["parameters"]) => {
    const source = new Blob([JSON.stringify(sketch)]);
    const references = [...sketch.points, ...sketch.lines ?? [], ...sketch.constraints].map(([id]) => id);
    if (sketch.translation) references.push(sketch.translation[0]);
    const sha256 = await digest(source);
    const recipe: Recipe = {
      protocol: 1, operation: "sketch.solve", version: 1, pins, parameters, toleranceMm: 1e-7,
      inputs: [{
        id: "profile", representation: sketchFormat, space: "design", units: "mm", references,
        bytes: source.size, sha256,
      }],
      outputs: [{ id: "solved", representation: solutionFormat }],
    };
    const result = await client.evaluate(JSON.stringify(recipe), [source]);
    if (await digest(source) !== sha256) throw new Error("Changed source");
    if (!result.ok) return result;
    const output = result.outputs.find(port => port.id === "solved");
    if (!output || output.sha256 !== await digest(output.data)) throw new Error("Invalid solution");
    const solution: SolvedSketch = JSON.parse(await output.data.text());
    return { ok: true, solution };
  };
}
