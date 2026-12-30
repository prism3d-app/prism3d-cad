import { runPlaneGcs, type SketchRequest } from "@prism3d/cad/planegcs";

// Test host only: no engine path or executable content comes from the sketch.
self.onmessage = async ({ data }: MessageEvent<SketchRequest>) => {
  try {
    const wasm = await (await fetch("/solver.wasm")).blob();
    self.postMessage(await runPlaneGcs(data, wasm));
  } catch {
    self.postMessage({ id: data.id, recipeSha256: data.recipeSha256, ok: false, reason: "failed" });
  }
};
