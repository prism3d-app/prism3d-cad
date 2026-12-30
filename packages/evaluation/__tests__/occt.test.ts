import { expect, test } from "bun:test";
import type { Recipe, Source } from "@prism3d/cad";
import { bindAdapter } from "@prism3d/cad/adapter";
import { brepFormat, occtAdapter, runOcct, stepFormat, type SolidKernel, type SolidRequest } from "@prism3d/cad/occt";

const wasm = new ArrayBuffer(1);
const pins = {
  engine: new Bun.CryptoHasher("sha256").update(wasm).digest("hex"),
  adapter: "a".repeat(64), extension: "b".repeat(64),
};
const box = { lengthMm: 40, widthMm: 24, heightMm: 20 };
const drill = { centerXMm: 28, centerYMm: 12, radiusMm: 3, depthMm: 4 };
const pattern = { ...drill, count: 1, pitchMm: 0 };
const bracket = { ...box, ...drill, thicknessMm: 4 };
const port = { id: "stock", representation: brepFormat };
const stock: Source = {
  ...port, bytes: 1, sha256: pins.engine, space: "design", units: "mm", references: [],
};
const selected = { ...stock, references: ["stock/top"] };
const tool = { ...stock, id: "cutter" };
const recipe: Recipe = {
  protocol: 1, version: 1, operation: "solid.bracket", inputs: [], outputs: [port],
  toleranceMm: 0.001, pins, parameters: bracket,
};
const holes = { ...recipe, operation: "solid.holes", inputs: [selected], parameters: pattern };
const limits = { maxInputBytes: 524288, maxOutputBytes: 524288, maxWorkingBytes: 1024 ** 3, timeoutMs: 1000 };

test("refuse unsupported selections, sizes and output identity before reading or starting", async () => {
  let opens = 0;
  const adapter = occtAdapter(pins, () => { opens++; throw new Error("Unexpected worker"); });
  const client = bindAdapter(adapter, limits, new AbortController().signal);
  for (const invalid of [
    { ...recipe, parameters: { ...bracket, extra: 1 } },
    { ...recipe, parameters: { ...bracket, radiusMm: -1 } },
    { ...recipe, toleranceMm: 0.0001 },
    { ...holes, inputs: [stock] },
    { ...holes, inputs: [{ ...selected, space: "local", transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] }] },
    { ...holes, parameters: { ...pattern, count: 17 } },
    { ...holes, parameters: { ...pattern, count: 2 } },
    { ...holes, parameters: { ...pattern, pitchMm: 2 } },
    { ...holes, operation: "solid.difference", parameters: {}, inputs: [stock, tool], outputs: [{ ...port, id: tool.id }] },
    { ...holes, operation: "solid.pair", parameters: {}, inputs: [stock, tool], outputs: [port, { ...port, id: "other" }] },
    { ...holes, operation: "solid.import", parameters: {}, inputs: [{ ...selected, representation: stepFormat }] },
  ]) {
    expect(await client.evaluate(JSON.stringify(invalid), [])).toEqual({ ok: false, reason: "unsupported" });
  }
  const large = { ...holes, inputs: [{ ...selected, bytes: 262145 }] };
  expect(await client.evaluate(JSON.stringify(large), [])).toEqual({ ok: false, reason: "limit" });
  expect(opens).toBe(0);
});

// Control-flow double only. The packed worker checks geometry with the real binary.
function kernel(): SolidKernel & Disposable {
  const bounds = { xmin: 0, ymin: 0, zmin: 0, xmax: 40, ymax: 24, zmax: 20 };
  const sides = [{ xmin: 40 }, { xmax: 0 }, { ymin: 24 }, { ymax: 0 }, { zmin: 20 }, { zmax: 0 }];
  return {
    makeBox: () => 1, makeCylinder: () => 2, makeLineEdge: () => 3, makeWire: () => 4,
    makeFace: () => 5, extrude: () => 6, translate: () => 7, cut: () => 8, importStep: () => 9,
    revolve: () => 20, pipe: () => 21, loft: () => 22, draftPrism: () => 23,
    threadGroove: () => 24, fillet: () => 25, chamfer: () => 26, shell: () => 27,
    fromBREPBinary: bytes => bytes[0]!, toBREPBinary: id => new Uint8Array([id]),
    getSubShapes: (_shape, type) => type === "solid" ? [10] : [11, 12, 13, 14, 15, 16],
    isValid: () => true, isSolid: () => true, getVolume: () => 19200,
    getBoundingBox: shape => ({ ...bounds, ...sides[shape - 11] }),
    [Symbol.dispose]() {},
  };
}

const blob = new Blob([wasm]);
function run(plan: Recipe, k = kernel(), sources = plan.inputs.map(() => blob)) {
  return runOcct({ id: "test", recipeSha256: pins.engine, recipe: plan, sources }, wasm, async () => k);
}

test("profile operations reject collapsed geometry and excessive thread turns", async () => {
  expect(await run({ ...recipe, operation: "solid.unknown" })).toMatchObject({ reason: "unsupported" });
  const cases = [
    ["revolve", { innerMm: 2, outerMm: 4, heightMm: 8, angleDeg: 180 }],
    ["sweep", { sideMm: 4, heightMm: 8 }],
    ["loft", { sideMm: 4, endMm: 2, heightMm: 8 }],
    ["taper", { sideMm: 10, heightMm: 5, angleDeg: 5 }],
    ["thread", { radiusMm: 4, pitchMm: 1, heightMm: 4 }],
    ["outline", { strokeMm: 1, heightMm: 2 }],
  ] as const;
  for (const [name, parameters] of cases) {
    const plan = { ...recipe, operation: `solid.${name}`, parameters };
    expect(occtAdapter(pins, () => { throw new Error(); }).requirements(plan)).not.toBeNull();
    expect((await run(plan)).ok).toBe(true);
  }
  for (const [name, parameters] of [
    ["revolve", { ...cases[0][1], angleDeg: 361 }],
    ["revolve", { ...cases[0][1], innerMm: 4 }],
    ["thread", { ...cases[4][1], heightMm: 7 }],
    ["taper", { ...cases[3][1], angleDeg: 50 }],
  ] as const) {
    expect(await run({ ...recipe, operation: `solid.${name}`, parameters })).toMatchObject({ reason: "unsupported" });
  }
});

test("box datums require a unique match, and impossible dimensions retain the requested location", async () => {
  const k = kernel();
  const edge = "stock/top-front";
  const fillet = { ...holes, operation: "solid.fillet", parameters: { radiusMm: 2 },
    inputs: [{ ...stock, references: [edge] }] };
  const shell = { ...holes, operation: "solid.shell", parameters: { wallMm: 2 } };
  expect((await run(shell, k)).ok).toBe(true);
  expect(await run({ ...shell, parameters: { wallMm: 13 } }, k)).toMatchObject({ reason: "invalid-feature" });
  expect(await run({ ...fillet, inputs: [selected] }, k)).toMatchObject({ reason: "missing-reference" });
  const { getSubShapes, getBoundingBox } = k;
  let edges: number[] = [];
  k.getSubShapes = (shape, type) => type === "edge" ? edges : getSubShapes(shape, type);
  k.getBoundingBox = shape => shape === 40 ? { ...getBoundingBox(15), ymax: 0 } : getBoundingBox(shape);
  expect(await run(fillet, k)).toMatchObject({ reason: "missing-reference" });
  edges = [40, 40];
  expect(await run(fillet, k)).toMatchObject({ reason: "ambiguous-reference", reference: edge });
  edges = [40];
  expect(await run({ ...fillet, parameters: { radiusMm: 21 } }, k)).toMatchObject({ reason: "invalid-feature", reference: edge });
  expect((await run(fillet, k)).ok).toBe(true);
  expect((await run({ ...fillet, operation: "solid.chamfer", parameters: { distanceMm: 2 } }, k)).ok).toBe(true);
});

test("pattern spacing is bound to member IDs rather than output order", async () => {
  const outputs = ["stock/1", "stock/0"].map(id => ({ ...port, id }));
  const plan = { ...recipe, operation: "solid.pattern", inputs: [stock], outputs, parameters: { count: 2, pitchMm: 30 } };
  const adapter = occtAdapter(pins, () => { throw new Error(); });
  expect(adapter.requirements(plan)).not.toBeNull();
  expect(adapter.requirements({ ...plan, outputs: [port, outputs[0]!] })).toBeNull();
  const k = kernel();
  k.translate = (_shape, x) => x;
  const result = await run(plan, k);
  if (!result.ok) throw new Error(result.reason);
  for (const output of result.outputs) {
    const bytes = new Uint8Array(await output.data.arrayBuffer());
    expect(bytes[0]).toBe(output.id === "stock/1" ? 30 : 0);
  }
});

test("reject invalid solid outputs without leaking a kernel or exposing a partial result", async () => {
  const k = kernel();
  let disposed = 0;
  k[Symbol.dispose] = () => { disposed++; };
  const pair = { ...recipe, operation: "solid.pair", parameters: {}, inputs: [stock, tool],
    outputs: [port, { ...port, id: tool.id }] };
  expect((await run(pair, k)).ok).toBe(true);
  k.toBREPBinary = () => new Uint8Array(262145);
  expect(await run(pair, k)).toMatchObject({ ok: false, reason: "limit" });
  k.isSolid = () => false;
  expect(await run(pair, k)).toMatchObject({ ok: false, reason: "failed" });
  expect(disposed).toBe(3);
  expect(await run(recipe, k, [new Blob([new Uint8Array(262145)])])).toMatchObject({ reason: "limit" });
  expect(await run({ ...recipe, pins: { ...pins, engine: pins.adapter } }, k)).toMatchObject({ reason: "unavailable" });
  expect(disposed).toBe(3);
});

test("holes require a single named face, interior clearance, non-overlap and a valid depth", async () => {
  const k = kernel();
  const invalid = { reason: "invalid-feature", reference: "stock/top", inputId: "stock" };
  expect(await run({ ...holes, parameters: { ...pattern, radiusMm: 12 } })).toMatchObject(invalid);
  expect(await run({ ...holes, parameters: { ...pattern, count: 2, pitchMm: 6 } })).toMatchObject(invalid);
  expect(await run({ ...holes, parameters: { ...pattern, depthMm: 20.1 } })).toMatchObject(invalid);
  expect((await run(holes)).ok).toBe(true);
  expect(await run({ ...holes, inputs: [{ ...selected, references: ["unknown"] }] }))
    .toMatchObject({ reason: "missing-reference", reference: "unknown" });
  k.getSubShapes = () => [11, 12];
  expect(await run(holes, k)).toMatchObject({ reason: "missing-reference" });
  k.getSubShapes = () => [15, 15];
  expect(await run(holes, k)).toMatchObject({ reason: "ambiguous-reference" });
  k.getSubShapes = () => [15];
  expect(await run(holes, k)).toMatchObject({ reason: "unsupported" });
});

test("refuse collapsed dimensions, split cuts, empty results and bad STEP headers", async () => {
  const k = kernel();
  const cut = { ...recipe, operation: "solid.difference", parameters: {}, inputs: [stock, tool] };
  const enclosure = { ...recipe, operation: "solid.enclosure", parameters: { ...box, wallMm: 2 } };
  expect((await run({ ...recipe, operation: "solid.extrude", parameters: box })).ok).toBe(true);
  expect((await run(enclosure)).ok).toBe(true);
  expect(await run({ ...enclosure, parameters: { ...box, wallMm: 12 } })).toMatchObject({ reason: "unsupported" });
  expect(await run({ ...recipe, parameters: { ...bracket, centerXMm: 7 } })).toMatchObject({ reason: "unsupported" });
  const step = { ...recipe, operation: "solid.import", parameters: {}, inputs: [{ ...stock, representation: stepFormat }] };
  expect(await run(step)).toMatchObject({ reason: "unsupported" });
  expect((await run(step, k, [new Blob(["ISO-10303-21;"])])).ok).toBe(true);
  k.getSubShapes = () => [1, 2];
  expect(await run(cut, k)).toMatchObject({ reason: "disconnected-result" });
  k.getSubShapes = () => [];
  expect(await run(cut, k)).toMatchObject({ reason: "empty-result" });
  k.getVolume = () => NaN;
  expect(await run(cut, k)).toMatchObject({ reason: "failed" });
});

test("worker replies are bound to the selected input and disposable session", async () => {
  let disposed = 0;
  const adapter = occtAdapter(pins, () => {
    const worker = {
      onmessage: (_event: { data: unknown }) => {},
      postMessage(job: SolidRequest) {
        void runOcct(job, wasm, async () => kernel()).then(data => worker.onmessage({ data }));
      },
      terminate() { disposed++; },
    };
    return worker as unknown as Worker;
  });
  const client = bindAdapter(adapter, limits, new AbortController().signal);
  const impossible = { ...holes, parameters: { ...pattern, depthMm: 21 } };
  expect(await client.evaluate(JSON.stringify(impossible), [blob]))
    .toEqual({ ok: false, reason: "invalid-feature", inputId: "stock", reference: "stock/top" });
  expect((await client.evaluate(JSON.stringify(recipe), [])).ok).toBe(true);
  expect(disposed).toBe(2);
});
