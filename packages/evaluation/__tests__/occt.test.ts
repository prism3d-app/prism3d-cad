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

const ports = (...ids: string[]) => ids.map(id => ({ id, representation: brepFormat }));
const members: Recipe = {
  ...recipe, operation: "solid.linear-members", inputs: [stock],
  outputs: ports("row/copy/3", "stock", "row/copy/1"), parameters: { count: 4, pitchMm: 6, omitMask: 4 },
};
const mirror = { ...members, operation: "solid.mirror-body", parameters: { planeXMm: -4 },
  outputs: ports("stock", "reflection/mirror") };
const split = { ...members, operation: "solid.split-x", parameters: { planeXMm: 10 },
  outputs: ports("cut/positive", "cut/negative") };
const join = { ...recipe, operation: "solid.join-overlap", inputs: [stock, tool], parameters: {} };

test("require exact unclipped slots and one producing namespace before reading any B-rep", async () => {
  const adapter = occtAdapter(pins, () => { throw Error("Unexpected worker"); });
  const client = bindAdapter(adapter, limits, new AbortController().signal);
  for (const base of [members, mirror, split, join]) expect(adapter.requirements(base)).not.toBeNull();
  for (const omitMask of [1, 2.5, -2, 16, 14, 2 ** 32 + 4]) {
    const parameters = { ...members.parameters, omitMask };
    expect(adapter.requirements({ ...members, parameters })).toBeNull();
  }
  for (const invalid of [
    { ...members, outputs: ports("row/copy/1", "row/copy/2", "stock") },
    { ...members, outputs: ports("row/copy/1", "other/copy/3", "stock") },
    { ...members, outputs: ports("stock/copy/1", "stock/copy/3", "stock") },
    { ...members, inputs: [selected] }, { ...members, parameters: { count: 4, pitchMm: 6 } },
    { ...members, parameters: { count: 4.5, pitchMm: 6, omitMask: 4 } },
    { ...members, parameters: { count: 4, pitchMm: 0, omitMask: 4 } },
    { ...mirror, outputs: ports("stock", "other/step/mirror") },
    { ...mirror, parameters: { planeXMm: -1001 } }, { ...split, outputs: ports("cut/positive", "stock") },
    { ...join, outputs: ports("cutter") }, { ...join, parameters: { extra: 1 } },
  ]) expect(await client.evaluate(JSON.stringify(invalid), [])).toEqual({ ok: false, reason: "unsupported" });
  const eight = { ...members, parameters: { count: 8, pitchMm: 6, omitMask: 0 },
    outputs: ports("stock", ...Array.from({ length: 7 }, (_, i) => `row/copy/${i + 1}`)) };
  expect(adapter.requirements(eight)).toMatchObject({ outputBytes: 8 * 262144 });
  expect(await client.evaluate(JSON.stringify(eight), [])).toEqual({ ok: false, reason: "limit" });
});

async function checkCopy({ id, data }: { id: string; data: Blob }) {
  if (id === "stock") {
    expect(data).toBe(blob);
    return;
  }
  const position = id.endsWith("mirror") ? 42 : id.endsWith("/1") ? 6 : 18;
  expect([...new Uint8Array(await data.arrayBuffer())]).toEqual([position, 99]);
}

test("pass through the original seed only for copies; order and other producers do not change slot positions", async () => {
  const k = { ...kernel(), translate: (_shape: number, x: number) => x, mirror: () => 42 };
  k.toBREPBinary = shape => new Uint8Array([shape, 99]);
  for (const request of [members, { ...members, outputs: ports("stock", "other/copy/1", "other/copy/3") }, mirror]) {
    const result = await run(request, k);
    if (!result.ok) throw Error(result.reason);
    for (const port of result.outputs) await checkCopy(port);
  }
  expect(await run(mirror)).toMatchObject({ reason: "unsupported" });
  expect(await run(split)).toMatchObject({ reason: "unsupported" });
  expect(await run(join)).toMatchObject({ reason: "unsupported" });
  expect(await run({ ...members, outputs: [port] })).toMatchObject({ reason: "unsupported" });
});

test("classify disjoint, touching, ambiguous and positive-volume overlap before union", async () => {
  const k = { ...kernel(), common: () => 2, distanceBetween: () => 1, fuse: () => 3 };
  let overlap = 0;
  k.getSubShapes = shape => shape === 2 ? (overlap ? [4] : []) : [5];
  k.getVolume = shape => shape === 2 ? overlap : shape === 5 ? 30 : 20;
  expect(await run(join, k)).toMatchObject({ reason: "disjoint" });
  k.distanceBetween = () => 0;
  expect(await run(join, k)).toMatchObject({ reason: "contact-only" });
  k.distanceBetween = () => 0.0001;
  expect(await run(join, k)).toMatchObject({ reason: "unsupported" });
  for (overlap of [0.0001, 20]) expect(await run(join, k)).toMatchObject({ reason: "unsupported" });
  overlap = 9;
  expect(await run(join, k)).toMatchObject({ reason: "failed" });
  overlap = 10;
  const result = await run(join, k);
  if (!result.ok) throw Error(result.reason);
  const [target] = result.outputs;
  expect(target!.id).toBe(stock.id);
  expect(new Uint8Array(await target!.data.arrayBuffer())[0]).toBe(5);
});

test("resolve both split halves by the signed plane and complete extents, not piece order", async () => {
  const k = { ...kernel(), split: () => 50, surfaceType: () => "plane" };
  const { getBoundingBox } = k;
  let halves = [2, 1];
  k.getSubShapes = (shape, type) => type === "solid" ? halves
    : Array.from({ length: 6 }, (_, i) => 10 * (shape + 1) + 1 + i);
  k.getVolume = shape => shape === 1 ? 4800 : shape === 2 ? 14400 : 19200;
  k.getBoundingBox = id => {
    if (id < 10) return { ...getBoundingBox(id), xmin: id === 2 ? 10 : 0, xmax: id === 1 ? 10 : 40 };
    const shape = Math.floor(id / 10) - 1;
    const plane = id % 10;
    const xmin = shape === 2 ? 10 : 0, xmax = shape === 1 ? 10 : 40;
    return { ...getBoundingBox(10 + plane), xmin: plane === 1 ? xmax : xmin, xmax: plane === 2 ? xmin : xmax };
  };
  for (halves of [[2, 1], [1, 2]]) {
    const result = await run(split, k);
    if (!result.ok) throw Error(result.reason);
    for (const { id, data } of result.outputs) {
      expect(new Uint8Array(await data.arrayBuffer())[0]).toBe(id.endsWith("negative") ? 1 : 2);
    }
  }
  halves = [1, 1];
  expect(await run(split, k)).toMatchObject({ reason: "failed" });
  halves = [1, 2, 3];
  expect(await run(split, k)).toMatchObject({ reason: "failed" });
  expect(await run({ ...split, parameters: { planeXMm: 0 } }, k)).toMatchObject({ reason: "unsupported" });
  k.surfaceType = () => "cylinder";
  expect(await run(split, k)).toMatchObject({ reason: "unsupported" });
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
