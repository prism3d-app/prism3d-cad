import { expect, test } from "bun:test";
import { Evaluator, type Job, type Recipe, type Reply } from "@prism3d/cad";
import { type Adapter } from "@prism3d/cad/adapter";
import { compareCandidate, type Comparison } from "@prism3d/cad/comparison";
import { meshFormat } from "@prism3d/cad/manifold";

const limits = { maxInputBytes: 32, maxOutputBytes: 512, maxWorkingBytes: 4096, maxRetainedBytes: 512, timeoutMs: 500 };
const pins = { engine: "1".repeat(64), adapter: "2".repeat(64), extension: "3".repeat(64) };
const choice = { ...pins, engine: "4".repeat(64), adapter: "5".repeat(64) };
const operation = { operation: "fixture.pair", version: 1, inputs: ["fixture.scale"], outputs: [meshFormat, meshFormat] };
const scale = new Blob(["2"]);
const recipe: Recipe = {
  protocol: 1, operation: operation.operation, version: 1, pins, parameters: {}, toleranceMm: 0.01,
  inputs: [{
    id: "profile", representation: "fixture.scale", space: "design", units: "mm", references: ["x", "y"],
    bytes: scale.size, sha256: new Bun.CryptoHasher("sha256").update("2").digest("hex"),
  }],
  outputs: ["left", "right"].map(id => ({ id, representation: meshFormat })),
};
const json = JSON.stringify(recipe, null, 2);

function mesh(points: number[], indices: number[]) {
  return new Blob([new Uint32Array([4, indices.length / 3]), new Float32Array(points), new Uint32Array(indices)]);
}

async function original(job: Job): Promise<Reply> {
  const s = Number(await job.sources[0]!.text());
  const outputs = job.recipe.outputs.map(port => {
    const x = port.id === "left" ? 0 : 10;
    const data = mesh([x, 0, 0, x + s, 0, 0, x, s, 0, x, 0, s], [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]);
    return { ...port, data };
  });
  return { id: job.id, recipeSha256: job.recipeSha256, ok: true, outputs };
}

// Construct from a unit simplex with different vertex and port order.
function alternative(offset = 0, open = false): Adapter {
  return {
    description: { pins: choice, operations: [operation] },
    requirements: () => ({ errorMm: 0.001, outputBytes: 512, workingBytes: 4096 }),
    open: () => ({
      dispose() {},
      async run(job) {
        const size = Number(await job.sources[0]!.text());
        const outputs = [...job.recipe.outputs].reverse().map(port => {
          const x = port.id === "left" ? offset : 10;
          const points = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0].map((v, i) => v * size + (i % 3 ? 0 : x));
          const faces = [0, 1, 2, 3, 1, 0, 3, 0, 2, 3, 2, 1];
          return { ...port, data: mesh(points, open ? faces.slice(3) : faces) };
        });
        return { id: job.id, recipeSha256: job.recipeSha256, ok: true, outputs };
      },
    }),
  };
}

async function fixture() {
  const client = new Evaluator({ pins, operations: [operation] }, limits, original);
  const adopted = await client.rebuild("pair", json, [scale]);
  if (!adopted.ok) throw new Error(adopted.reason);
  const request: Comparison = {
    adopted, json, pins: choice, sources: [scale], required: [operation],
    resolve: (id, reference) => [`${id}/${reference}`], maxVolumeChangeMm3: 0.01,
  };
  return { client, request, adopted };
}

const run = (request: Comparison, adapter = alternative()) =>
  compareCandidate(request, adapter, limits, new AbortController().signal, new AbortController().signal);

test("equivalent, translated and open alternatives are isolated from the adopted recipe and cache", async () => {
  const { request, adopted, client } = await fixture();
  const report = await run(request);
  if (!report.ok) throw new Error(report.reason);
  expect(report.compatible).toBe(true);
  expect(report.changes.map(c => [c.id, c.changed, c.to.euler])).toEqual([["left", true, 2], ["right", true, 2]]);
  expect(report.cost.adoptedBytes).toBe(208);
  expect(report.cost.candidateBytes).toBe(208);
  expect(report.cost.candidateMs).toBeGreaterThanOrEqual(0);
  expect(report.adopted.recipe.pins).toEqual(pins);
  expect(report.candidate.provenance.recipe.pins).toEqual(choice);
  expect(report.candidate.provenance.recipeSha256).not.toBe(report.adopted.recipeSha256);
  expect(JSON.parse(report.candidateJson).inputs[0].references).toEqual(["profile/x", "profile/y"]);
  const shifted = await run(request, alternative(1));
  if (!shifted.ok) throw new Error(shifted.reason);
  expect(shifted.compatible).toBe(false);
  expect(shifted.changes.map(c => c.compatible)).toEqual([false, true]);
  expect(shifted.changes.find(c => c.id === "left")?.lowerMm).toBeCloseTo(1);
  const open = await run(request, alternative(0, true));
  if (!open.ok) throw new Error(open.reason);
  expect(open.compatible).toBe(false);
  expect(open.changes.every(c => c.to.defects.includes("open-edge"))).toBe(true);
  Object.assign(report.adopted.recipe, { toleranceMm: 100 });
  expect(adopted.provenance.recipe).toEqual(recipe);
  const hit = await client.rebuild("pair", json, [scale]);
  expect(hit.ok && hit.provenance.reusedFrom).toBe(adopted.provenance.id);
  expect(client.retainedBytes).toBe(208);
});

test("refuse missing capabilities, unavailable builds and non-unique mappings before opening a session", async () => {
  const { request } = await fixture();
  let opened = false;
  const adapter = { ...alternative(), open() { opened = true; throw new Error("unexpected execution"); } };
  const check = (patch: Partial<Comparison>) => run({ ...request, ...patch }, adapter);
  expect(await check({ required: [{ ...operation, version: 2 }] })).toEqual({ ok: false, reason: "unsupported" });
  expect(await check({ pins })).toEqual({ ok: false, reason: "unavailable" });
  expect(await check({ resolve: () => [] })).toMatchObject({ reason: "missing-reference", reference: "x" });
  expect(await check({ resolve: () => ["a", "b"] })).toMatchObject({ reason: "ambiguous-reference", reference: "x" });
  expect(await check({ resolve: () => ["a"] })).toMatchObject({ reason: "ambiguous-reference", reference: "y" });
  expect(await check({ sources: [new Blob(["3"])] })).toEqual({ ok: false, reason: "source-mismatch" });
  expect(await check({ maxVolumeChangeMm3: NaN })).toEqual({ ok: false, reason: "invalid-request" });
  expect(await check({ resolve: () => { throw new Error("resolver offline"); } })).toEqual({ ok: false, reason: "failed" });
  expect(opened).toBe(false);
});

test("reject stale adopted JSON, altered outputs and malformed candidate geometry", async () => {
  const { request, adopted } = await fixture();
  expect(await run({ ...request, json: json + " " })).toEqual({ ok: false, reason: "stale" });
  expect(await run({ ...request, json: "{}" })).toEqual({ ok: false, reason: "stale" });
  const outputs = [...adopted.outputs];
  expect(await run({ ...request, adopted: { ...adopted, outputs: [] } })).toEqual({ ok: false, reason: "invalid-result" });
  const bad = { ...alternative(), open: () => ({
    dispose() {},
    async run(job: Job): Promise<Reply> {
      return { id: job.id, recipeSha256: job.recipeSha256, ok: true,
        outputs: job.recipe.outputs.map(port => ({ ...port, data: scale })) };
    },
  }) };
  expect(await run(request, bad)).toEqual({ ok: false, reason: "invalid-mesh" });
  Object.assign(outputs[0]!, { sha256: choice.engine });
  expect(await run(request)).toEqual({ ok: false, reason: "stale" });
  Object.assign(outputs[0]!, { units: "cm" });
  expect(await run(request)).toEqual({ ok: false, reason: "invalid-result" });
});

test("cancellation and withdrawal dispose only the candidate, including when it never replies", async () => {
  const { client, request } = await fixture();
  for (const reason of ["withdrawn", "cancelled"] as const) {
    const started = Promise.withResolvers<void>();
    let disposed = 0;
    const grant = new AbortController(), cancel = new AbortController();
    const candidate = { ...alternative(), open: () => ({
      dispose() { disposed++; },
      run() { started.resolve(); return new Promise<Reply>(() => {}); },
    }) };
    const compare = () => compareCandidate(request, candidate, limits, grant.signal, cancel.signal);
    const pending = compare();
    await started.promise;
    (reason === "withdrawn" ? grant : cancel).abort();
    expect(await pending).toEqual({ ok: false, reason });
    expect(await compare()).toEqual({ ok: false, reason });
    expect(disposed).toBe(1);
    expect(client.retainedBytes).toBe(208);
  }
  expect((await run(request)).ok).toBe(true);
});

test("withdrawal during reference mapping prevents further mapping and execution", async () => {
  const { request } = await fixture();
  const grant = new AbortController();
  let calls = 0;
  const resolve = () => { calls++; grant.abort(); return ["match"]; };
  const result = await compareCandidate({ ...request, resolve }, alternative(), limits, grant.signal, new AbortController().signal);
  expect(result).toEqual({ ok: false, reason: "withdrawn" });
  expect(calls).toBe(1);
});
