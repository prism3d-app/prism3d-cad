import { OcctKernel } from "./dist/index.js";
import { runOcct } from "./occt.js";

self.onmessage = async ({ data }) => {
  const response = await fetch("/dist/occt-wasm.wasm");
  const reply = await runOcct(data, await response.arrayBuffer(), async wasm => {
    const kernel = await OcctKernel.init({ wasm });
    self.postMessage("ready");
    return kernel;
  });
  self.postMessage(reply);
};
