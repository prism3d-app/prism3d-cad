import { expect, test } from "bun:test";
import { Evaluator, placePointMm, type Job, type Recipe, type Reply, type Result, type Source } from "@prism3d/cad";

const pins = { engine: "1".repeat(64), adapter: "2".repeat(64), extension: "3".repeat(64) };
const mesh = "fixture.mesh";
const operation = { operation: "fixture.mount", version: 1, inputs: [mesh], outputs: [mesh] };
const provider = { pins, operations: [operation, { ...operation, outputs: [mesh, mesh] }] };
const limits = { maxInputBytes: 4, maxOutputBytes: 8, timeoutMs: 1000 };
const body = new Blob(["body"]);
const input: Source = {
  id: "step/1", representation: mesh, space: "design", units: "mm", references: ["face/1"],
  bytes: 4, sha256: "230d8358dc8e8890b4c58deeb62912ee2f20357ae92a5cc861b98e68fe31acb5",
};
const joined = { id: "joined", representation: mesh };
const recipe: Recipe = {
  protocol: 1, pins, operation: operation.operation, version: 1, toleranceMm: 0.01,
  parameters: { diameterMm: 6.2 }, inputs: [input], outputs: [joined],
};
const json = JSON.stringify(recipe);
const run = (client: Evaluator) => client.evaluate(json, [body]);

function success(result: Result) {
  if (!result.ok) throw new Error(result.reason);
  return result;
}

function complete({ id, recipeSha256 }: Job): Reply {
  return { id, recipeSha256, ok: true, outputs: [{ ...joined, data: new Blob(["part"]) }] };
}

function client(reply: (job: Job) => Reply = complete) {
  return new Evaluator(provider, limits, async job => reply(job));
}

test("reject malformed control, unsupported signatures and stale pins without running the provider", async () => {
  let calls = 0;
  const evaluator = client(job => { calls++; return complete(job); });
  const check = (patch: object) => evaluator.evaluate(JSON.stringify({ ...recipe, ...patch }), [body]);
  for (const patch of [
    { extra: 1 }, { version: 0 }, { parameters: { x: "1" } }, { toleranceMm: 0 }, { pins: { ...pins, engine: "1" } },
    { outputs: [] }, { outputs: [joined, joined] }, { outputs: [{ ...joined, id: "" }] },
    { inputs: [input, input] }, { inputs: [{ ...input, references: ["a", "a"] }] },
    { inputs: [{ ...input, bytes: -1 }] }, { inputs: [{ ...input, sha256: "unknown" }] },
    { inputs: [{ ...input, space: "local" }] }, { inputs: [{ ...input, units: "cm" }] },
    { inputs: [{ ...input, transform: [] }] }, { inputs: [{ ...input, unexpected: true }] },
  ]) expect(await check(patch)).toEqual({ ok: false, reason: "invalid-request" });
  for (const patch of [
    { protocol: 2 }, { operation: "other" }, { version: 2 }, { inputs: [] },
    { inputs: [{ ...input, representation: "solid" }] }, { outputs: [{ ...joined, representation: "solid" }] },
  ]) expect(await check(patch)).toEqual({ ok: false, reason: "unsupported" });
  for (const pin of ["engine", "adapter", "extension"]) {
    expect(await check({ pins: { ...pins, [pin]: "9".repeat(64) } })).toEqual({ ok: false, reason: "unavailable" });
  }
  expect(await evaluator.evaluate("not JSON", [])).toEqual({ ok: false, reason: "invalid-request" });
  expect(await evaluator.evaluate("π".repeat(32769), [])).toEqual({ ok: false, reason: "limit" });
  expect(calls).toBe(0);
  expect((await run(evaluator)).ok).toBe(true);
  expect(calls).toBe(1);
});

test("millimetres before rotation and translation, with no double placement or implicit mirroring", async () => {
  const local = { ...input, space: "local", units: "in", transform: [0,-1,0,12, 1,0,0,8, 0,0,1,1] } as const;
  const check = (source: Source) => client().evaluate(JSON.stringify({ ...recipe, inputs: [source] }), [body]);
  const placed = success(await check(local)).provenance.recipe.inputs[0]!;
  expect(placePointMm(placed, [1, 0, 0])).toEqual([12, 33.4, 1]);
  expect(placePointMm(input, [12, 33.4, 1])).toEqual([12, 33.4, 1]);
  for (const x of [-1, 0, 2]) {
    expect(await check({ ...local, transform: [x,0,0,0, 0,1,0,0, 0,0,1,0] })).toEqual({ ok: false, reason: "unsupported" });
  }
});

test("validate byte counts, digest and aggregate limits before dispatch", async () => {
  let calls = 0;
  const evaluator = client(job => { calls++; return complete(job); });
  expect(() => new Evaluator(provider, { ...limits, timeoutMs: 0 }, async job => complete(job))).toThrow(RangeError);
  expect(await evaluator.evaluate(json, [])).toEqual({ ok: false, reason: "invalid-request" });
  expect(await evaluator.evaluate(json, [new Blob(["large"])])).toEqual({ ok: false, reason: "limit" });
  for (const bytes of ["", "bad", "foot"]) {
    expect(await evaluator.evaluate(json, [new Blob([bytes])])).toEqual({ ok: false, reason: "source-mismatch" });
  }
  expect(calls).toBe(0);
});

test("order detachable outputs by caller identity and reject leaked tools or partial replies", async () => {
  const figure = { id: "figure", representation: mesh, data: body };
  const base = { id: "base", representation: mesh, data: new Blob(["foot"]) };
  const pair = JSON.stringify({ ...recipe, outputs: [figure, base].map(({ id, representation }) => ({ id, representation })) });
  const withOutputs = (outputs: typeof figure[]) => client(({ id, recipeSha256 }) => ({
    id, recipeSha256, ok: true, outputs,
  })).evaluate(pair, [body]);
  const result = success(await withOutputs([base, figure]));
  expect(result.outputs.map(output => output.id)).toEqual(["figure", "base"]);
  expect(result.outputs[1]).toMatchObject({
    space: "design", units: "mm", bytes: 4, sha256: "22e4f6912a6980d6fd59e0c5409247407491282cc8dbd009734066b8393a5761",
  });
  for (const outputs of [
    [figure], [figure, figure], [figure, base, { ...base, id: "cutter" }], [figure, { ...base, id: "cutter" }],
    [figure, { ...base, representation: "other" }], [figure, { ...base, data: new Blob() }],
  ]) expect(await withOutputs(outputs)).toEqual({ ok: false, reason: "invalid-result" });
  expect(await withOutputs([figure, { ...base, data: new Blob(["large"]) }])).toEqual({ ok: false, reason: "limit" });
  expect(success(await run(client())).outputs.map(output => output.id)).toEqual(["joined"]);
});

test("comparison and executor mutations cannot rewrite adopted provenance or undo bytes", async () => {
  const sources = [body];
  const adopted = client(job => {
    (job.recipe.inputs as Source[]).length = 0;
    return complete(job);
  });
  const pending = adopted.evaluate(json, sources);
  sources[0] = new Blob(["edit"]);
  const original = success(await pending);
  expect(original.provenance.recipe).toEqual(recipe);
  const other = client();
  (other.describe().operations as unknown[]).length = 0;
  const candidate = success(await other.evaluate(JSON.stringify({ ...recipe, toleranceMm: 0.02 }), [body]));
  expect(candidate.provenance.recipeSha256).not.toBe(original.provenance.recipeSha256);
  expect(original.provenance.recipe.toleranceMm).toBe(0.01);
  expect(await body.text()).toBe("body");
  const output = original.outputs.find(port => port.id === joined.id);
  expect(await output?.data.text()).toBe("part");
});

test("repair outcomes identify only requested references; exceptions and withdrawal never return bytes", async () => {
  for (const reason of ["missing-reference", "ambiguous-reference", "split-reference"] as const) {
    const repair = { ok: false, reason, inputId: input.id, reference: "face/1" } as const;
    expect(await run(client(job => ({ ...job, ...repair })))).toEqual(repair);
    expect(await run(client(job => ({ ...job, ...repair, reference: "face/2" })))).toEqual({ ok: false, reason: "invalid-result" });
  }
  for (const reason of [
    "unsupported", "unavailable", "limit", "withdrawn", "failed", "invalid-mesh",
    "contact-only", "disjoint", "empty-result", "disconnected-result",
  ] as const) {
    expect(await run(client(job => ({ ...job, ok: false, reason })))).toEqual({ ok: false, reason });
  }
  const invalid = { ok: false, reason: "invalid-result" } as const;
  expect(await run(client(job => ({ ...job, ok: false, reason: "other" } as unknown as Reply)))).toEqual(invalid);
  expect(await run(client(() => null as unknown as Reply))).toEqual(invalid);
  expect(await run(client(() => { throw new Error("trap"); }))).toEqual({ ok: false, reason: "failed" });
});

const solve = { operation: "sketch.solve", version: 1 };
const sketch = { ...input, references: ["anchor", "width", "height"] };
const conflict = { ok: false, reason: "constraint-conflict", inputId: sketch.id } as const;

test("a conflict copies requested constraint IDs without replacing the previous solved sketch", async () => {
  const references = ["width", "anchor"];
  const solver = new Evaluator(
    { pins, operations: [{ ...operation, ...solve }] }, { ...limits, maxRetainedBytes: 4 },
    async job => job.recipe.parameters["width"] === 12
      ? complete(job)
      : { ...job, ...conflict, references, outputs: [{ ...joined, data: body }] },
  );
  const rebuild = (width: number) => solver.rebuild("sketch", JSON.stringify({
    ...recipe, ...solve, inputs: [sketch], parameters: { width },
  }), [body]);
  const previous = success(await rebuild(12));
  const result = await rebuild(10);
  references[0] = "foreign";
  expect(result).toEqual({ ...conflict, references: ["width", "anchor"] });
  expect(success(await rebuild(12)).provenance.reusedFrom).toBe(previous.provenance.id);
  expect((await solver.evaluate(JSON.stringify(previous.provenance.recipe), [body])).ok).toBe(true);
});

test("sketch conflicts must be bounded, scoped to one input, and from the negotiated invocation", async () => {
  const names = Array.from({ length: 65 }, (_, i) => `dimension/${i}`);
  const inputs = [{ ...input, references: names }, { ...sketch, id: "other" }];
  const check = (references: unknown, patch: object = {}, signature = solve) => {
    const evaluator = new Evaluator(
      { pins, operations: [{ ...operation, ...signature, inputs: [mesh, mesh] }] },
      { ...limits, maxInputBytes: 8 },
      async job => ({ ...job, ...conflict, references, ...patch } as Reply),
    );
    return evaluator.evaluate(JSON.stringify({ ...recipe, ...signature, inputs }), [body, body]);
  };
  const invalid = { ok: false, reason: "invalid-result" } as const;
  for (const references of [[], null, undefined, "width", names, ["anchor"], [null], [names[0], names[0]], Array(1)]) {
    expect(await check(references)).toEqual(invalid);
  }
  const one = names.slice(0, 1);
  expect(await check(one, { inputId: "missing" })).toEqual(invalid);
  expect(await check(one, {}, { ...solve, operation: "fixture.mount" })).toEqual(invalid);
  expect(await check(one, {}, { ...solve, version: 2 })).toEqual(invalid);
  expect(await check(one, { id: "old" })).toEqual({ ok: false, reason: "stale" });
  expect(await check(one, { recipeSha256: pins.engine })).toEqual({ ok: false, reason: "stale" });
  for (const references of [one, names.slice(0, 64)]) {
    expect(await check(references)).toEqual({ ...conflict, references });
  }
});

test("the recipe digest covers exact bytes, ordered operands and named references", async () => {
  const two = { pins, operations: [{ ...operation, inputs: [mesh, mesh] }] };
  const evaluator = new Evaluator(two, { ...limits, maxInputBytes: 8 }, async job => complete(job));
  const second = { ...input, id: "step/2" };
  const evaluate = async (inputs: Source[]) => {
    const text = JSON.stringify({ ...recipe, inputs });
    const result = success(await evaluator.evaluate(text, [body, body]));
    expect(result.provenance.recipeSha256).toBe(new Bun.CryptoHasher("sha256").update(text).digest("hex"));
    return result.provenance.recipeSha256;
  };
  const first = await evaluate([input, second]);
  expect(await evaluate([second, input])).not.toBe(first);
  expect(await evaluate([input, { ...second, references: ["edge/2"] }])).not.toBe(first);
  const limited = new Evaluator(two, { ...limits, maxInputBytes: 7 }, async job => complete(job));
  expect(await limited.evaluate(JSON.stringify({ ...recipe, inputs: [input, second] }), [body, body]))
    .toEqual({ ok: false, reason: "limit" });
});

test("supersession rejects even an identical recipe's old job and ignores late completion", async () => {
  const started = Promise.withResolvers<Job>();
  const late = Promise.withResolvers<Reply>();
  let first = true;
  const evaluator = new Evaluator(provider, limits, async job => {
    if (!first) return complete(job);
    first = false;
    started.resolve(job);
    return late.promise;
  });
  const pending = run(evaluator);
  const oldJob = await started.promise;
  const replacement = run(evaluator);
  expect(await pending).toEqual({ ok: false, reason: "cancelled" });
  expect(oldJob.signal.aborted).toBe(true);
  late.resolve(complete(oldJob));
  const next = success(await replacement);
  expect(next.provenance.id).not.toBe(oldJob.id);
  expect(next.provenance.recipeSha256).toBe(oldJob.recipeSha256);
  expect(await run(client(() => complete(oldJob)))).toEqual({ ok: false, reason: "stale" });
  expect(await run(client(job => ({ ...complete(job), recipeSha256: pins.engine })))).toEqual({ ok: false, reason: "stale" });
});

test("cancel during preparation and time out an unresponsive executor, then retry", async () => {
  let hang = true;
  const evaluator = new Evaluator(provider, { ...limits, timeoutMs: 100 }, async job => {
    if (!hang) return complete(job);
    hang = false;
    return new Promise<Reply>(() => {});
  });
  const pending = run(evaluator);
  evaluator.cancel();
  expect(await pending).toEqual({ ok: false, reason: "cancelled" });
  expect(await run(evaluator)).toEqual({ ok: false, reason: "timeout" });
  expect((await run(evaluator)).ok).toBe(true);
});
