import { runClipper2, type BooleanRequest } from "@prism3d/cad/clipper2";

self.onmessage = async ({ data }: MessageEvent<BooleanRequest>) => {
  try {
    const module = await (await fetch("/boolean.wasm")).blob();
    self.postMessage("loaded");
    self.postMessage(await runClipper2(data, module));
  } catch {
    self.postMessage({ id: data.id, recipeSha256: data.recipeSha256, ok: false, reason: "failed" });
  }
};
