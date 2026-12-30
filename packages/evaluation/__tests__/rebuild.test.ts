import { expect, test } from "bun:test";
import { Evaluator, type Evaluated, type Job, type Recipe, type Reply, type Result, type Source } from "@prism3d/cad";
import { bindAdapter, type Adapter } from "@prism3d/cad/adapter";

const mesh = "fixture.mesh";
const pins = { engine: "1".repeat(64), adapter: "2".repeat(64), extension: "3".repeat(64) };
const limits = { maxInputBytes: 1024, maxOutputBytes: 1024, maxRetainedBytes: 1024, timeoutMs: 1000 };
const single = { operation: "fixture.shape", version: 1, inputs: [mesh], outputs: [mesh] };
const description = {
  pins, operations: [single, { ...single, version: 2 }, { ...single, inputs: [mesh, mesh] },
    { ...single, outputs: [mesh, mesh] }],
};
const original = new Blob(["figure"]);
const figure: Source = {
  id: "sculpt", units: "mm", space: "design", representation: mesh, bytes: original.size, references: ["tip"],
  sha256: new Bun.CryptoHasher("sha256").update("figure").digest("hex"),
};
const tool = { ...figure, id: "tool", references: ["axis"] };
const recipe: Recipe = {
  pins, protocol: 1, operation: single.operation, version: 1, inputs: [figure], outputs: [{ id: "result", representation: mesh }],
  parameters: { size: 6 }, toleranceMm: 0.01,
};
const json = JSON.stringify(recipe);

function complete(job: Job, text: string): Reply {
  const outputs = job.recipe.outputs.map(port => ({ ...port, data: new Blob([text]) }));
  return { id: job.id, recipeSha256: job.recipeSha256, ok: true, outputs };
}

function success(result: Result) {
  if (!result.ok) throw new Error(result.reason);
  return result;
}

function named(result: Result, id = "result") {
  const output = success(result).outputs.find(port => port.id === id);
  if (!output) throw new Error(`Missing output ${id}`);
  return output;
}

function operand({ id, bytes, sha256, representation, space, units }: Evaluated): Source {
  return { id, bytes, sha256, representation, space, units, references: [] };
}

async function compose(client: Evaluator, size: number) {
  const shape = async (id: string, value: number) => {
    const text = JSON.stringify({ ...recipe, parameters: { size: value }, outputs: [{ id, representation: mesh }] });
    return named(await client.rebuild(id, text, [original]), id);
  };
  const inputs = [await shape("figure", 10), await shape("mount", size)];
  const text = JSON.stringify({ ...recipe, inputs: inputs.map(operand) });
  return success(await client.rebuild("join", text, inputs.map(input => input.data)));
}

test("a changed mount leaves the figure alone and recomposes to the same cold bytes", async () => {
  const calls: string[] = [];
  const execute = async (job: Job) => {
    calls.push(job.recipe.outputs[0]!.id);
    const sources = await Promise.all(job.sources.map(blob => blob.text()));
    return complete(job, `${sources.join("+")}:${job.recipe.parameters["size"]}`);
  };
  const client = new Evaluator(description, limits, execute);
  const first = await compose(client, 6);
  const edited = await compose(client, 8);
  const replay = await compose(client, 8);
  expect(calls).toEqual(["figure", "mount", "result", "mount", "result"]);
  expect(replay.provenance.reusedFrom).toBe(edited.provenance.id);
  expect(replay.provenance.id).not.toBe(edited.provenance.id);
  expect(edited.provenance.recipeSha256).not.toBe(first.provenance.recipeSha256);
  const cold = await compose(new Evaluator(description, { ...limits, maxRetainedBytes: 0 }, execute), 8);
  expect(cold.provenance.recipeSha256).toBe(edited.provenance.recipeSha256);
  expect(await named(cold).data.text()).toBe(await named(edited).data.text());
  expect(named(cold).sha256).toBe(named(replay).sha256);
});

test("the same step ID never masks changes to the resolved recipe", async () => {
  const client = new Evaluator(description, limits, async job => complete(job, "x"));
  const local = { ...figure, space: "local", units: "cm", transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] };
  for (const patch of [
    { version: 2 }, { toleranceMm: 0.02 }, { inputs: [{ ...figure, references: ["other"] }] },
    { inputs: [local] }, { inputs: [{ ...local, units: "in" }] },
    { inputs: [{ ...local, transform: [1, 0, 0, 3, 0, 1, 0, 0, 0, 0, 1, 0] }] },
    { inputs: [figure, tool] }, { inputs: [tool, figure] },
  ]) {
    const text = JSON.stringify({ ...recipe, ...patch });
    const sources = Array(patch.inputs?.length ?? 1).fill(original);
    const cold = success(await client.evaluate(text, sources));
    const rebuilt = success(await client.rebuild("same", text, sources));
    expect(rebuilt.provenance.reusedFrom).toBeUndefined();
    expect(rebuilt.provenance.recipeSha256).toBe(cold.provenance.recipeSha256);
    expect(success(await client.rebuild("same", text, sources)).provenance.reusedFrom).toBe(rebuilt.provenance.id);
  }
});

test("missing dependencies, altered bytes and different builds never hit an old entry", async () => {
  const execute = async (job: Job) => complete(job, job.recipe.pins.engine);
  const client = new Evaluator(description, limits, execute);
  const first = success(await client.rebuild("same", json, [original]));
  expect(await client.rebuild("", json, [original])).toEqual({ ok: false, reason: "invalid-request" });
  expect(await client.rebuild("same", json, [undefined])).toEqual({ ok: false, reason: "missing-input" });
  expect(await client.rebuild("same", json, [new Blob(["forged"])]))
    .toEqual({ ok: false, reason: "source-mismatch" });
  for (const key of ["engine", "adapter", "extension"]) {
    const choice = { ...pins, [key]: "9".repeat(64) };
    const text = JSON.stringify({ ...recipe, pins: choice });
    expect(await client.rebuild("same", text, [original])).toEqual({ ok: false, reason: "unavailable" });
    const other = new Evaluator({ ...description, pins: choice }, limits, execute);
    const rebuilt = success(await other.rebuild("same", text, [original]));
    expect(rebuilt.provenance.reusedFrom).toBeUndefined();
    expect(rebuilt.provenance.recipeSha256).not.toBe(first.provenance.recipeSha256);
    expect(named(rebuilt).sha256).toBe(named(await other.evaluate(text, [original])).sha256);
  }
  const hit = success(await client.rebuild("same", json, [original]));
  expect(hit.provenance.reusedFrom).toBe(first.provenance.id);
  expect(success(await client.evaluate(json, [original])).provenance.reusedFrom).toBeUndefined();
});

test("evict whole least recently used steps, including multi-output replacement and explicit release", async () => {
  const execute = async (job: Job) => complete(job, "part");
  expect(() => new Evaluator(description, { ...limits, maxRetainedBytes: -1 }, execute)).toThrow(RangeError);
  const client = new Evaluator(description, { ...limits, maxRetainedBytes: 8 }, execute);
  const run = async (name: string) => success(await client.rebuild(name, json, [original])).provenance;
  const a = await run("a");
  await run("b");
  expect((await run("a")).reusedFrom).toBe(a.id);
  await run("c");
  expect((await run("a")).reusedFrom).toBe(a.id);
  expect((await run("b")).reusedFrom).toBeUndefined();
  expect(client.retainedBytes).toBe(8);
  const pair = JSON.stringify({ ...recipe, outputs: [{ id: "figure", representation: mesh }, ...recipe.outputs] });
  const result = success(await client.rebuild("b", pair, [original]));
  expect(client.retainedBytes).toBe(8);
  client.release("a");
  expect(client.retainedBytes).toBe(8);
  client.release("b");
  client.release("b");
  expect(client.retainedBytes).toBe(0);
  expect(await named(result, "figure").data.text()).toBe("part");
  const small = new Evaluator(description, { ...limits, maxRetainedBytes: 4 }, execute);
  await small.rebuild("b", json, [original]);
  expect(success(await small.rebuild("b", pair, [original])).outputs).toHaveLength(2);
  expect(small.retainedBytes).toBe(0);
});

test("one-byte entries cannot grow cache metadata without bound", async () => {
  const client = new Evaluator(description, limits, async job => complete(job, "x"));
  for (let i = 0; i < 257; i++) success(await client.rebuild(`step-${i}`, json, [original]));
  expect(client.retainedBytes).toBe(256);
  expect(success(await client.rebuild("step-0", json, [original])).provenance.reusedFrom).toBeUndefined();
  expect(client.retainedBytes).toBe(256);
});

test("retention is opt-in; exact bytes and not just parsed field values identify a recipe", async () => {
  const execute = async (job: Job) => complete(job, "x");
  const cold = new Evaluator(description, { maxInputBytes: 10, maxOutputBytes: 10, timeoutMs: 1000 }, execute);
  await cold.rebuild("a", json, [original]);
  expect(cold.retainedBytes).toBe(0);
  expect(success(await cold.rebuild("a", json, [original])).provenance.reusedFrom).toBeUndefined();
  const client = new Evaluator(description, limits, execute);
  const first = success(await client.rebuild("a", json, [original]));
  const second = success(await client.rebuild("a", json + "\n", [original]));
  expect(second.provenance.recipeSha256).not.toBe(first.provenance.recipeSha256);
  expect(second.provenance.reusedFrom).toBeUndefined();
});

test("reuse rechecks admission and withdrawal drops all bytes without keeping a worker", async () => {
  const grant = new AbortController();
  let checks = 0, released = 0;
  const adapter: Adapter = {
    description,
    requirements: () => ++checks === 2 ? null : { errorMm: 0, outputBytes: 4, workingBytes: 1 },
    open: () => ({ run: async job => complete(job, "part"), dispose() { released++; } }),
  };
  const client = bindAdapter(adapter, { ...limits, maxWorkingBytes: 1 }, grant.signal);
  const build = () => client.rebuild("a", json, [original]);
  const result = success(await build());
  Object.assign(named(result), { sha256: "changed", data: new Blob(["other"]) });
  expect(await build()).toEqual({ ok: false, reason: "unsupported" });
  const hit = success(await build());
  expect(await named(hit).data.text()).toBe("part");
  expect(named(hit).sha256).not.toBe("changed");
  expect(checks).toBe(3);
  expect(released).toBe(1);
  expect(client.retainedBytes).toBe(4);
  grant.abort();
  expect(client.retainedBytes).toBe(0);
  expect(await build()).toEqual({ ok: false, reason: "withdrawn" });
});

test("cancelled builds and stale replies cannot overwrite a newer result or repopulate released steps", async () => {
  const started = Promise.withResolvers<Job>();
  const late = Promise.withResolvers<Reply>();
  let calls = 0;
  const client = new Evaluator(description, limits, async job => {
    if (++calls === 1) {
      started.resolve(job);
      return late.promise;
    }
    if (calls === 2) return { ...complete(job, "stale"), id: "old" };
    return complete(job, "good");
  });
  const build = () => client.rebuild("a", json, [original]);
  const pending = build();
  const first = await started.promise;
  client.release("a");
  expect(await pending).toEqual({ ok: false, reason: "cancelled" });
  expect(await build()).toEqual({ ok: false, reason: "stale" });
  expect(client.retainedBytes).toBe(0);
  const valid = success(await build());
  late.resolve(complete(first, "late"));
  expect(success(await build()).provenance.reusedFrom).toBe(valid.provenance.id);
  client.release();
  expect(client.retainedBytes).toBe(0);
});
