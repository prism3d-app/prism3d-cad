import { runPlaneGcs, type SketchRequest } from "@prism3d/cad/planegcs";
import { hash } from "../../src/cad-pin";
import { engine, limits, moduleBytes, type Identity } from "./profile";

function receive<T>() {
  return new Promise<T>(resolve =>
    self.addEventListener("message", (event: MessageEvent<T>) => resolve(event.data), { once: true }));
}

async function solve() {
  const module = await receive<Blob>();
  const request = await receive<SketchRequest>();
  const { id, recipeSha256 } = request;
  if (!(module instanceof Blob) || module.size !== moduleBytes || request.sources.length !== 1
    || request.sources[0]!.size > limits.maxInputBytes || hash(new Uint8Array(await module.arrayBuffer())) !== engine) {
    throw Error("Unexpected sketch binding");
  }
  // A frame is ready, but no instance exists until the host sends the permit.
  const permit = receive<Identity>();
  self.postMessage({ status: "loaded", id, recipeSha256 });
  const approved = await permit;
  if (approved.id !== id || approved.recipeSha256 !== recipeSha256) throw Error("Unexpected permit");
  self.postMessage(await runPlaneGcs(request, module));
}

void solve().catch(error => {
  queueMicrotask(() => { throw error; });
});
