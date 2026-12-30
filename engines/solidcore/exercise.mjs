import { bindAdapter, brepFormat, solidcoreAdapter } from "./solidcore.js";

const limits = { maxInputBytes: 524288, maxOutputBytes: 524288, maxWorkingBytes: 1024 ** 3, timeoutMs: 15000 };
const bore = { centerXMm: 28, centerYMm: 12, radiusMm: 3, depthMm: 4 };
const initial = { lengthMm: 40, widthMm: 24, heightMm: 20, thicknessMm: 4, ...bore };
const edited = { ...initial, lengthMm: 48, centerXMm: 36, radiusMm: 4 };

async function digest(blob) {
  const hash = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function evaluate(receiver, recipe, sources) {
  const start = performance.now();
  const result = await receiver.evaluate(JSON.stringify(recipe), sources);
  if (!result.ok) return result;
  const [body] = result.outputs;
  if (body.id !== recipe.outputs[0].id || body.units !== "mm" || body.space !== "design") throw new Error("Lost body");
  return { data: body.data, bytes: body.bytes, sha256: body.sha256, elapsedMs: performance.now() - start };
}

function caller(pins, engine) {
  const grant = new AbortController();
  let interrupt = false;
  const adapter = solidcoreAdapter(pins, () => {
    const worker = new Worker("/adapter-worker.mjs", { type: "module" });
    worker.addEventListener("message", event => {
      if (event.data !== "ready") return;
      event.stopImmediatePropagation();
      if (interrupt) client.cancel();
    });
    worker.postMessage(engine);
    return worker;
  });
  const client = bindAdapter(adapter, limits, grant.signal);
  const small = bindAdapter(adapter, { ...limits, maxWorkingBytes: 1024 }, grant.signal);
  return async (parameters, mode = "run", source, reference = "stock/top") => {
    const output = { id: source ? "stock" : "bracket", representation: brepFormat };
    const inputs = source ? [{
      ...output, references: [reference], bytes: source.size, sha256: await digest(source),
      space: "design", units: "mm",
    }] : [];
    const recipe = {
      protocol: 1, version: 1, operation: source ? "solid.holes" : "solid.bracket",
      pins, parameters, toleranceMm: 0.001, inputs, outputs: [output],
    };
    interrupt = mode === "cancel";
    const receiver = mode === "limit" ? small : client;
    return evaluate(receiver, recipe, source ? [source] : []);
  };
}

export async function exercise(pins) {
  const [engine, stock, ambiguous] = document.querySelector("input").files;
  const call = caller(pins, engine);
  const refused = await call(initial, "limit");
  const stopped = await call(initial, "cancel");
  const first = await call(initial);
  const parts = [first, await call({ ...initial, depthMm: 2 }), await call(edited), await call({ ...edited, depthMm: 2 })];
  const hole = { ...bore, count: 1, pitchMm: 0 };
  const stockHash = await digest(stock);
  const missing = await call(hole, "run", stock, "unknown");
  const multiple = await call(hole, "run", ambiguous);
  const invalid = await call({ ...hole, radiusMm: 12 }, "run", stock);
  const drilled = await call(hole, "run", stock);
  const preserved = first.data && first.sha256 === await digest(first.data) && stockHash === await digest(stock);
  return { refused, stopped, parts, missing, multiple, invalid, drilled, preserved };
}
