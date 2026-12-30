import { runPlaneGcs, type SketchRequest } from "@prism3d/cad/planegcs";

// Test host only: no engine path or executable content comes from the sketch.
self.onmessage = async ({ data }: MessageEvent<SketchRequest>) => {
  try {
    const wasm = await (await fetch("/solver.wasm")).blob();
    if (self.location.search === "?interrupt") {
      // Test-only barrier: the request and real module are resident. The host
      // must terminate this worker; there is deliberately no geometry reply.
      self.postMessage("loaded");
      return;
    }
    self.postMessage(await runPlaneGcs(data, wasm));
  } catch {
    self.postMessage({ id: data.id, recipeSha256: data.recipeSha256, ok: false, reason: "failed" });
  }
};
