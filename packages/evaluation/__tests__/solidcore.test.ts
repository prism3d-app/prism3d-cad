import { expect, test } from "bun:test";
import { bindAdapter } from "@prism3d/cad/adapter";
import type { Recipe } from "@prism3d/cad";
import {
  brepFormat, runSolidcore, solidcoreAdapter, type SolidcoreKernel, type SolidRequest,
} from "@prism3d/cad/solidcore";

const wasm = new ArrayBuffer(1);
const pins = {
  engine: new Bun.CryptoHasher("sha256").update(wasm).digest("hex"),
  adapter: "a".repeat(64), extension: "b".repeat(64),
};
const limits = { maxInputBytes: 524288, maxOutputBytes: 524288, maxWorkingBytes: 1024 ** 3, timeoutMs: 1000 };
const bore = { centerXMm: 28, centerYMm: 12, radiusMm: 3, depthMm: 4 };
const parameters = { lengthMm: 40, widthMm: 24, heightMm: 20, thicknessMm: 4, ...bore };
const port = { id: "part", representation: brepFormat };
const bracket: Recipe = {
  protocol: 1, pins, operation: "solid.bracket", version: 1, parameters,
  toleranceMm: 0.001, inputs: [], outputs: [port],
};
const stock = {
  ...port, space: "design", units: "mm", sha256: pins.engine, bytes: 1, references: ["stock/top"],
} as const;
const pattern = { ...bore, count: 1, pitchMm: 0 };
const holes: Recipe = { ...bracket, operation: "solid.holes", inputs: [stock], parameters: pattern };

test("negotiate exact roles, dimensions, tolerances and budgets before opening a worker", async () => {
  let opened = 0;
  const adapter = solidcoreAdapter(pins, () => { opened++; throw new Error("unexpected open"); });
  const client = bindAdapter(adapter, limits, new AbortController().signal);
  const call = (recipe: Recipe) => client.evaluate(JSON.stringify(recipe), []);
  for (const invalid of [
    { ...bracket, operation: "solid.import" },
    { ...bracket, toleranceMm: 0.0001 },
    { ...bracket, outputs: [{ ...port, representation: "solid.step" }] },
    { ...holes, outputs: [{ ...port, id: "cutter" }] },
    { ...holes, inputs: [{ ...stock, references: [] }] },
    { ...holes, parameters: { ...pattern, count: 2 } },
    { ...holes, parameters: { ...pattern, pitchMm: 3 } },
  ]) expect(await call(invalid)).toEqual({ ok: false, reason: "unsupported" });
  for (const edit of [
    { extra: 0 }, { lengthMm: 1001 }, { radiusMm: -1 }, { centerXMm: 7 }, { centerYMm: 21 },
    { heightMm: 4 }, { depthMm: 4.01 }, { depthMm: 3.9999 },
  ]) {
    expect(await call({ ...bracket, parameters: { ...parameters, ...edit } })).toEqual({ ok: false, reason: "unsupported" });
  }
  expect(await call({ ...holes, inputs: [{ ...stock, bytes: 262145 }] })).toEqual({ ok: false, reason: "limit" });
  expect(opened).toBe(0);
});

// Only the ABI is doubled. The separate packed browser test executes the locked kernel.
function kernel(result = (3n << 32n) | 32n): SolidcoreKernel {
  return {
    memory: new WebAssembly.Memory({ initial: 1 }), reserve: () => 16,
    bracket: () => result, holes: () => result,
  };
}

function run(recipe: Recipe, k: SolidcoreKernel, sources = recipe.inputs.map(() => new Blob([wasm]))) {
  return runSolidcore({ id: "job", recipeSha256: pins.adapter, recipe, sources }, wasm, async () => k);
}

test("reject unverified bytes, unsupported calls, bad memory ranges and traps", async () => {
  const k = kernel();
  expect(await run({ ...bracket, pins: { ...pins, engine: pins.adapter } }, k)).toMatchObject({ reason: "unavailable" });
  expect(await run({ ...bracket, operation: "solid.extrude" }, k)).toMatchObject({ reason: "unsupported" });
  expect(await run(holes, k, [])).toMatchObject({ reason: "unsupported" });
  expect(await run(holes, k, [new Blob([new Uint8Array(262145)])])).toMatchObject({ reason: "limit" });
  expect(await run(bracket, kernel(262145n << 32n))).toMatchObject({ reason: "limit" });
  for (const value of [0n, 1n, 4n << 32n, (5n << 32n) | 65534n]) {
    expect(await run(bracket, kernel(value))).toMatchObject({ ok: false, reason: "failed" });
  }
  k.reserve = () => 0;
  expect(await run(holes, k)).toMatchObject({ reason: "failed" });
  k.bracket = () => { throw new WebAssembly.RuntimeError("trap"); };
  expect(await run(bracket, k)).toMatchObject({ reason: "failed" });
});

test("locate stock refusals, never return a partial cut", async () => {
  const refusal = { id: "job", recipeSha256: pins.adapter, ok: false } as const;
  const located = { ...refusal, inputId: port.id, reference: "stock/top" };
  for (const [code, reason] of [[1n, "missing-reference"], [2n, "ambiguous-reference"], [4n, "invalid-feature"]] as const) {
    expect(await run(holes, kernel(code))).toEqual({ ...located, reason });
  }
  expect(await run(holes, kernel(3n))).toEqual({ ...refusal, reason: "unsupported" });
  expect(await run({ ...holes, inputs: [{ ...stock, references: ["old"] }] }, kernel()))
    .toEqual({ ...located, reason: "missing-reference", reference: "old" });
});

test("check parameter order, copy results before disposal and recover after a worker error", async () => {
  const k = kernel();
  const calls: number[][] = [];
  const bytes = new Uint8Array(k.memory.buffer);
  k.bracket = k.holes = (...args) => {
    calls.push(args);
    bytes.set([1, 2, 3], 32);
    return (3n << 32n) | 32n;
  };
  let stopped = 0;
  const adapter = solidcoreAdapter(pins, () => {
    const worker = {
      onmessage: (_event: { data: unknown }) => {},
      onerror: () => {},
      postMessage(request: SolidRequest) {
        if (!stopped) return worker.onerror();
        void runSolidcore(request, wasm, async () => k).then(data => worker.onmessage({ data }));
      },
      terminate() { stopped++; bytes.fill(0); },
    };
    return worker as unknown as Worker;
  });
  const client = bindAdapter(adapter, limits, new AbortController().signal);
  expect(await client.evaluate(JSON.stringify(bracket), [])).toEqual({ ok: false, reason: "failed" });
  for (const recipe of [bracket, holes]) {
    const result = await client.evaluate(JSON.stringify(recipe), recipe.inputs.map(() => new Blob([wasm])));
    if (!result.ok) throw new Error(`Unexpected refusal: ${result.reason}`);
    const body = result.outputs.find(output => output.id === port.id);
    expect(await body?.data.bytes()).toEqual(new Uint8Array([1, 2, 3]));
  }
  expect(stopped).toBe(3);
  expect(calls).toEqual([[40, 24, 20, 4, 28, 12, 3, 4], [28, 12, 3, 4]]);
});
