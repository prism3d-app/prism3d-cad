import { bindAdapter } from "@prism3d/cad/adapter";
import { brepFormat, occtAdapter } from "@prism3d/cad/occt";
import { digest, edited, initial, moved, pocket, precisionCaller } from "./precision.mjs";

const box = { lengthMm: 40, widthMm: 24, heightMm: 20 };
const workerUrl = "/worker.js";

function output(result, expected) {
  if (!result.ok) throw Error(result.reason);
  const [port] = result.outputs;
  if (result.outputs.length !== 1 || port.id !== expected || port.representation !== brepFormat
    || port.space !== "design" || port.units !== "mm") throw Error("Unexpected body");
  return port.data;
}

async function stockInput(data) {
  return { id: "stock", representation: brepFormat, references: ["stock/top"],
    bytes: data.size, sha256: await digest(data), space: "design", units: "mm", data };
}

function readback(wasm, engine, solid) {
  const worker = new Worker(workerUrl, { type: "module" });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(reject, Error("Bounded readback timed out")), 10000);
    function finish(settle, value) {
      clearTimeout(timer);
      worker.terminate();
      settle(value);
    }
    worker.onmessage = ({ data }) => finish(resolve, data);
    worker.onerror = ({ message }) => finish(reject, Error(message));
    worker.postMessage(wasm);
    worker.postMessage({ solid, engine });
  });
}

export async function exercise(wasm, pins) {
  const call = precisionCaller({ bindAdapter, brepFormat, factory: occtAdapter, pins, engine: new Blob([wasm]), workerUrl });
  const inspect = result => readback(new Blob([wasm]), pins.engine, result);
  const brackets = [];
  for (const parameters of [initial, edited]) {
    brackets.push(await inspect(output(await call("bracket", parameters, [], ["bracket"]), "bracket")));
  }
  const resized = await stockInput(output(await call("extrude", { ...box, lengthMm: 48 }), "stock"));
  const shell = await inspect(output(await call("shell", { wallMm: 3 }, [resized]), "stock"));
  const stock = await stockInput(output(await call("extrude", box), "stock"));
  const bores = [];
  for (const parameters of [pocket, moved]) {
    bores.push(await inspect(output(await call("holes", parameters, [stock]), "stock")));
  }
  const invalid = await call("holes", pocket, [{ ...stock, references: ["lost/edge"] }]);
  const unsupported = await call("revolve", { innerMm: 2, outerMm: 4, heightMm: 8, angleDeg: 270 });
  return { brackets, shell, bores, invalid, unsupported, preserved: stock.sha256 === await digest(stock.data) };
}
