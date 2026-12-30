import { runSolidcore } from "./solidcore.js";

// The host selects a local File; this worker never resolves an engine URL.
let engine;
self.onmessage = async ({ data }) => {
  if (data instanceof File) {
    engine = data;
    return;
  }
  const reply = await runSolidcore(data, await engine.arrayBuffer(), async bytes => {
    const module = await WebAssembly.compile(bytes);
    if (WebAssembly.Module.imports(module).length) throw new Error("Unexpected imports");
    const kernel = new WebAssembly.Instance(module).exports;
    postMessage("ready");
    return kernel;
  });
  postMessage(reply);
};
