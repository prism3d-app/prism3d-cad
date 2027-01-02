import { runSolidcore, type SolidcoreKernel, type SolidRequest } from "@prism3d/cad/solidcore";
import { maximumPages } from "./profile";

function receive<T>() {
  return new Promise<T>(resolve =>
    self.addEventListener("message", (event: MessageEvent<T>) => resolve(event.data), { once: true }));
}

async function execute() {
  const wasm = await receive<Blob>();
  const request = await receive<SolidRequest>();
  const { id, recipeSha256 } = request;
  const reply = await runSolidcore(request, await wasm.arrayBuffer(), async bytes => {
    const module = await WebAssembly.compile(bytes);
    if (WebAssembly.Module.imports(module).length) throw Error("Unexpected Solidcore imports");
    const permit = receive<{ id: string; recipeSha256: string }>();
    self.postMessage({ status: "loaded", id, recipeSha256 });
    const permitId = await permit;
    if (permitId.id !== id || permitId.recipeSha256 !== recipeSha256) throw Error("Unexpected Solidcore permit");
    const kernel = new WebAssembly.Instance(module).exports as unknown as SolidcoreKernel;
    if (kernel.memory.buffer.byteLength > maximumPages * 65536) throw Error("Unexpected Solidcore memory");
    return kernel;
  });
  self.postMessage(reply);
}

void execute().catch(error => {
  queueMicrotask(() => { throw error; });
});
