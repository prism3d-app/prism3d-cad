import { expect, test } from "bun:test";
import { Evaluator, type Recipe } from "@prism3d/cad";
import { compareSolidResults, type SolidComparison, type SolidEvidence, type SolidReadback } from "@prism3d/cad/comparison";
import { brepFormat as occt } from "@prism3d/cad/occt";
import { brepFormat as solidcore } from "@prism3d/cad/solidcore";

const bore = { centerXMm: 28, centerYMm: 12, radiusMm: 3, depthMm: 4 };
const size = { lengthMm: 40, widthMm: 24, heightMm: 20 };
const digest = (value: string) => new Bun.CryptoHasher("sha256").update(value).digest("hex");

function measured(holes: boolean) {
  return { length: 40, width: 24, height: 20, x: 28, y: 12, radius: 3, depth: 4,
    floor: holes ? 16 : 0, volumeMm3: (holes ? 19200 : 5376) - 36 * Math.PI, faces: holes ? 8 : 9 };
}

function intent(representation: SolidEvidence["representation"], holes: boolean) {
  const pins = { engine: digest(representation), adapter: digest(`a:${representation}`), extension: digest(`e:${representation}`) };
  const stock = new Blob([representation]);
  const id = holes ? "stock" : "bracket";
  const recipe: Recipe = {
    protocol: 1, pins, operation: holes ? "solid.holes" : "solid.bracket", version: 1, toleranceMm: 0.001,
    parameters: holes ? { ...bore, count: 1, pitchMm: 0 } : { ...size, thicknessMm: 4, ...bore },
    inputs: holes ? [{ id, representation, bytes: stock.size, sha256: digest(representation),
      references: ["stock/top"], space: "design", units: "mm" }] : [],
    outputs: [{ id, representation }],
  };
  return { recipe, pins, stock, id };
}

async function side(representation: SolidEvidence["representation"], holes: boolean): Promise<SolidEvidence> {
  const { recipe, pins, stock, id } = intent(representation, holes);
  const readerSha256 = digest(`reader:${representation}`);
  const operations = [{ operation: recipe.operation, version: 1, inputs: recipe.inputs.map(p => p.representation), outputs: [representation] }];
  const client = new Evaluator({ pins, operations }, { maxInputBytes: 1024, maxOutputBytes: 1024, timeoutMs: 1000 },
    async job => ({ id: job.id, recipeSha256: job.recipeSha256, ok: true,
      outputs: [{ id, representation, data: new Blob([`fixture:${representation}`]) }] }));
  const json = JSON.stringify(recipe, null, 2);
  const receipt = await client.evaluate(json, holes ? [stock] : []);
  if (!receipt.ok) throw Error(receipt.reason);
  const port = receipt.outputs.find(output => output.id === id);
  if (!port) throw Error(`Missing named fixture output ${id}`);
  return {
    pins, readerSha256, json, representation, receipt, elapsedMs: 5,
    stock: holes ? { data: stock, revisionSha256: digest("blank"), ...size } : null,
    readback: {
      id: receipt.provenance.id, recipeSha256: digest(json), readerSha256, outputId: id, outputSha256: port.sha256,
      bytes: port.bytes, validSingleSolid: true, space: "design", units: "mm", approach: "-Z",
      errorMm: 1e-5, volumeErrorMm3: 1e-6,
      matches: { "bore/axis": [`${representation}/axis`], "stock/top": ["stock/top"] },
      measurements: measured(holes),
    },
  };
}

async function fixture(holes = false) {
  return { adopted: await side(occt, holes), candidate: await side(solidcore, holes), maxVolumeChangeMm3: 0.001 };
}

const run = (request: SolidComparison, patch: Partial<SolidEvidence> = {}) =>
  compareSolidResults({ ...request, candidate: { ...request.candidate, ...patch } },
    new AbortController().signal, new AbortController().signal);

test("compare cold named outputs in either direction without exchanging private stock", async () => {
  for (const holes of [false, true]) {
    const request = await fixture(holes);
    const { adopted, candidate } = request;
    expect(await run(request)).toMatchObject({ ok: true, compatible: true, status: "within-limits",
      outputId: holes ? "stock" : "bracket", expectedFaces: holes ? 8 : 9, volumeMm3: { delta: 0 } });
    expect(await run({ ...request, adopted: candidate, candidate: adopted })).toMatchObject({ compatible: true });
  }
});

test("an equal-volume shifted axis, incorrect topology or unresolved error cannot pass", async () => {
  const request = await fixture();
  const read = request.candidate.readback!;
  const check = (patch: Partial<SolidReadback>) => run(request, { readback: { ...read, ...patch } });
  const shifted = await check({ measurements: { ...read.measurements, x: 27 } });
  expect(shifted).toMatchObject({ compatible: false, status: "different", volumeMm3: { delta: 0 } });
  if (shifted.ok) expect(shifted.dimensionsMm.find(d => d.key === "x")?.delta).toBe(1);
  expect(await check({ validSingleSolid: false })).toMatchObject({ compatible: false, status: "different" });
  expect(await check({ measurements: { ...read.measurements, faces: 10 } })).toMatchObject({ status: "different" });
  for (const patch of [{ errorMm: 0.001 }, { volumeErrorMm3: 0.001 }]) {
    expect(await check(patch)).toMatchObject({ compatible: false, status: "inconclusive" });
  }
  expect(await run(request, { readback: null })).toEqual({ ok: false, reason: "inconclusive" });
  expect(await check({ approach: "+Z" as "-Z" })).toMatchObject({ reason: "unsupported" });
  expect(await check({ matches: {} })).toMatchObject({ reason: "missing-reference" });
  expect(await check({ matches: { "bore/axis": ["left", "right"] } })).toMatchObject({ reason: "ambiguous-reference" });
  expect(await check({ errorMm: NaN })).toMatchObject({ reason: "invalid-result" });
});

test("bind original JSON, cold invocation, output bytes, reader, expected pins and stock revision", async () => {
  const request = await fixture(true);
  const { json, receipt, readback, pins, stock } = request.candidate;
  const read = readback!, blank = stock!;
  for (const patch of [
    { json: `${json} ` }, { readerSha256: digest("other") }, { readback: { ...read, bytes: 42 } },
    { readback: { ...read, id: "old" } }, { readback: { ...read, outputId: "tool" } },
    { stock: { ...blank, revisionSha256: digest("new") } }, { stock: { ...blank, widthMm: 12 } },
    { receipt: { ...receipt, outputs: [{ ...receipt.outputs[0]!, data: new Blob(["x".repeat(read.bytes)]) }] } },
  ]) expect(await run(request, patch)).toEqual({ ok: false, reason: "stale" });
  expect(await run(request, { stock: null })).toMatchObject({ reason: "missing-input" });
  expect(await run(request, { stock: { ...blank, lengthMm: NaN } })).toMatchObject({ reason: "invalid-request" });
  expect(await run(request, { receipt: null as unknown as typeof receipt })).toMatchObject({ reason: "invalid-result" });
  expect(await run(request, { stock: { ...blank, data: new Blob(["other"]) } })).toMatchObject({ reason: "source-mismatch" });
  expect(await run(request, { pins: { ...pins, engine: digest("another") } })).toMatchObject({ reason: "unavailable" });
  expect(await run(request, { representation: occt })).toMatchObject({ reason: "unsupported" });
  expect(await run(request, { receipt: { ...receipt, outputs: [] } })).toMatchObject({ reason: "invalid-result" });
  const reused = { ...receipt, provenance: { ...receipt.provenance, reusedFrom: "old" } };
  expect(await run(request, { receipt: reused })).toMatchObject({ reason: "invalid-result" });
  const colliding = { "stock/top": ["same"], "bore/axis": ["same"] };
  expect(await run(request, { readback: { ...read, matches: colliding } })).toMatchObject({ reason: "ambiguous-reference" });
});

test("a different feature or tolerance is not a provider comparison even with a fresh receipt", async () => {
  const request = await fixture();
  const candidate = await side(solidcore, true);
  expect(await run({ ...request, candidate })).toMatchObject({ reason: "stale" });
  const { receipt, readback } = request.candidate;
  const recipe = { ...receipt.provenance.recipe, toleranceMm: 0.01 };
  const json = JSON.stringify(recipe);
  const provenance = { ...receipt.provenance, recipe, recipeSha256: digest(json) };
  expect(await run(request, { json, receipt: { ...receipt, provenance },
    readback: { ...readback!, recipeSha256: provenance.recipeSha256 } })).toMatchObject({ reason: "unsupported" });
});

test("snapshot before hashing, discard cancelled and withdrawn reports, retry on untouched receipts", async () => {
  const request = await fixture();
  const copy = structuredClone(request);
  const pending = run(copy);
  Object.assign(copy.adopted.readback!, { outputId: "later" });
  expect(await pending).toMatchObject({ compatible: true });
  for (const reason of ["cancelled", "withdrawn"] as const) {
    const grant = new AbortController(), cancel = new AbortController();
    const comparison = compareSolidResults(request, grant.signal, cancel.signal);
    (reason === "cancelled" ? cancel : grant).abort();
    expect(await comparison).toEqual({ ok: false, reason });
  }
  expect(await run(request)).toMatchObject({ compatible: true });
});
