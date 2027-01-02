import { runOcct } from "@prism3d/cad/occt";
import { digest } from "./precision.mjs";
import { inspect } from "./inspect-body.mjs";
import { selectedImports } from "./abi.mjs";
import policy from "./imports.json";
import { OcctKernel } from "./vendor/index.js";
import createOcctWasm from "./vendor/occt-wasm.js";

const operations = new Set(["solid.bracket", "solid.shell", "solid.extrude", "solid.holes"]);

async function open(wasm) {
  try {
    return await initialize(wasm);
  } catch (error) {
    console.error(error);
    throw error;
  }
}

async function initialize(wasm) {
  const compiled = await WebAssembly.compile(wasm);
  const raw = await createOcctWasm({
    instantiateWasm(offered, receive) {
      let memory;
      const instance = new WebAssembly.Instance(compiled, selectedImports(compiled, offered, policy, () => memory));
      memory = instance.exports.memory;
      if (memory.buffer.byteLength !== 256 * 1024 ** 2) throw Error("Unexpected OpenCascade memory");
      receive(instance, compiled);
      return instance.exports;
    },
  });
  return new OcctKernel(raw);
}

function receive() {
  return new Promise(resolve =>
    self.addEventListener("message", ({ data }) => resolve(data), { once: true }));
}

async function run() {
  const source = await receive();
  const request = await receive();
  if (!(source instanceof Blob)) throw Error("Expected host-selected Wasm");
  if (request.solid instanceof Blob) {
    if (await digest(source) !== request.engine || request.solid.size > 262144) throw Error("Unapproved readback");
    using kernel = await open(await source.arrayBuffer());
    self.postMessage(await inspect(kernel, request.solid));
    return;
  }
  if (request.recipe.protocol !== 1 || request.recipe.version !== 1 || !operations.has(request.recipe.operation)) {
    self.postMessage({ id: request.id, recipeSha256: request.recipeSha256, ok: false, reason: "unsupported" });
    return;
  }
  self.postMessage(await runOcct(request, await source.arrayBuffer(), open));
}

void run().catch(error => {
  queueMicrotask(() => { throw error; });
});
