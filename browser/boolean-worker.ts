import { runManifold, type BooleanRequest } from "@prism3d/cad/manifold";

// Test host only: the offline harness serves just the hash-checked fixture build.
self.onmessage = async ({ data }: MessageEvent<BooleanRequest>) => {
  try {
    const module = await (await fetch("/boolean.wasm")).blob();
    self.postMessage("loaded");
    self.postMessage(await runManifold(data, module));
  } catch {
    self.postMessage({ id: data.id, recipeSha256: data.recipeSha256, ok: false, reason: "failed" });
  }
};
