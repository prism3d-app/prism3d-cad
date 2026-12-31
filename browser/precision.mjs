// One packed consumer, two separately built providers. Never translate B-reps
// or try another provider on failure.
export const precisionLimits = {
  maxInputBytes: 524288, maxOutputBytes: 3 * 262144, maxWorkingBytes: 1024 ** 3, timeoutMs: 15000,
};

export const bore = { centerXMm: 28, centerYMm: 12, radiusMm: 3, depthMm: 4 };
export const initial = { lengthMm: 40, widthMm: 24, heightMm: 20, thicknessMm: 4, ...bore };
export const edited = { ...initial, lengthMm: 48, centerXMm: 36, radiusMm: 4 };
export const pocket = { ...bore, count: 1, pitchMm: 0 };
export const moved = { ...pocket, centerXMm: 24, radiusMm: 4, depthMm: 2 };

export async function digest(blob) {
  const hash = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function precisionCaller({ bindAdapter, brepFormat, factory, pins, engine, workerUrl = "/adapter-worker.mjs" }) {
  const grant = new AbortController();
  let interrupt = false;
  const adapter = factory(pins, () => {
    const worker = new Worker(workerUrl, { type: "module" });
    worker.addEventListener("message", event => {
      if (event.data !== "ready") return;
      event.stopImmediatePropagation();
      if (interrupt) clients.run.cancel();
    });
    if (engine) worker.postMessage(engine);
    return worker;
  });
  const client = overrides => bindAdapter(adapter, { ...precisionLimits, ...overrides }, grant.signal);
  const clients = { run: client({}), limit: client({ maxWorkingBytes: 1024 }), timeout: client({ timeoutMs: 1 }) };
  return async (operation, parameters, sources = [], names = ["stock"], mode = "run", capture) => {
    const recipe = {
      protocol: 1, version: 1, operation: `solid.${operation}`, pins, parameters, toleranceMm: 0.001,
      inputs: sources.map(({ data, ...source }) => source),
      outputs: names.map(id => ({ id, representation: brepFormat })),
    };
    interrupt = mode === "cancel";
    const receiver = interrupt ? clients.run : clients[mode];
    const json = JSON.stringify(recipe);
    capture?.(json);
    return receiver.evaluate(json, sources.map(s => s.data));
  };
}
