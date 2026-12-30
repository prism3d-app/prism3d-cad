import { expect, test } from "bun:test";
import { Evaluator, type Source } from "@prism3d/cad";
import {
  discover, Generator, type Declaration, type Job, type Preview, type Reply, type Selection,
} from "@prism3d/cad/generator";

const limits = { maxSteps: 2, maxOutputBytes: 2048, timeoutMs: 1000 };
const pins = { engine: "a".repeat(64), adapter: "b".repeat(64), extension: "c".repeat(64) };
const operation = { operation: "fixture.panel", version: 1 };
const provider = { pins, operations: [{ ...operation, inputs: [], outputs: ["panel"] }] };
const declaration = {
  protocol: 1, command: "fixture.tray", version: 2,
  parameters: [
    { id: "width", kind: "length", min: 1, max: 100, default: 40 },
    { id: "tilt", kind: "angle", min: -90, max: 90, default: -15 },
    { id: "cells", kind: "count", min: 1, max: 10, default: 2 },
    { id: "ratio", kind: "real", min: 0, max: 1, default: 0.5 },
    { id: "lip", kind: "toggle", default: true },
  ],
  dependencies: ["base", "cover"].map(id => ({
    ...operation, inputs: [], output: { id, representation: "panel" }, toleranceMm: 0.01,
  })),
  expansion: "executor",
} satisfies Declaration;
const json = JSON.stringify(declaration);
const values = { width: 40, tilt: -15, cells: 2, ratio: 0.5, lip: true };
const steps = [
  { outputId: "cover", parameters: { width: 42 } },
  { outputId: "base", parameters: { width: 40 } },
];

async function selection(text = json): Promise<Selection> {
  const info = await discover(text);
  if (!info.ok) throw Error(info.reason);
  const { command, version } = info.declaration;
  return {
    pin: { command, version, declarationSha256: info.declarationSha256,
      packageSha256: "d".repeat(64), buildSha256: "e".repeat(64) },
    provider: structuredClone(provider),
  };
}

function success(result: Preview) {
  if (!result.ok) throw Error(result.reason);
  return result;
}

function reply({ id, requestSha256 }: Job, answer: unknown = steps): Reply {
  return { id, requestSha256, json: JSON.stringify(answer) };
}

test("discover a data-only panel and evaluate edited recipes without executing generator code", async () => {
  const text = JSON.stringify({
    ...declaration,
    expansion: [
      { outputId: "cover", parameters: { lip: { parameter: "lip" }, thickness: 2 } },
      { outputId: "base", parameters: { widthMm: { parameter: "width" }, tiltDeg: { parameter: "tilt" } } },
    ],
  } satisfies Declaration);
  const info = await discover(text);
  if (!info.ok) throw Error(info.reason);
  const defaults = Object.fromEntries(info.declaration.parameters.map(p => [p.id, p.default]));
  expect(defaults).toEqual(values);
  const selected = await selection(text);
  const client = new Generator(() => selected, limits);
  const original = success(await client.preview(text, defaults));
  const edit = success(await client.preview(text, { ...defaults, width: 52, lip: false }));
  expect(original.recipes.map(r => r.parameters)).toEqual([{ widthMm: 40, tiltDeg: -15 }, { lip: 1, thickness: 2 }]);
  expect(edit.recipes.map(r => r.parameters)).toEqual([{ widthMm: 52, tiltDeg: -15 }, { lip: 0, thickness: 2 }]);
  expect(edit.provenance.requestSha256).not.toBe(original.provenance.requestSha256);
  const replay = success(await client.preview(text, defaults));
  expect(replay.recipes).toEqual(original.recipes);
  expect(replay.provenance.id).not.toBe(original.provenance.id);
  expect(replay.provenance.requestSha256).toBe(original.provenance.requestSha256);
  const evaluator = new Evaluator(provider, { ...limits, maxInputBytes: 10 }, async ({ id, recipeSha256, recipe }) => ({
    id, recipeSha256, ok: true,
    outputs: [{ ...recipe.outputs[0]!, data: new Blob([String(recipe.parameters["widthMm"])]) }],
  }));
  const base = edit.recipes.find(recipe => recipe.outputs.some(port => port.id === "base"));
  const result = await evaluator.evaluate(JSON.stringify(base), []);
  expect(result.ok && await result.outputs.find(port => port.id === "base")?.data.text()).toBe("52");
});

test("closed declarations reject code, malformed controls, bad defaults, duplicate IDs and unknown bindings", async () => {
  const length = declaration.parameters[0]!;
  const base = declaration.dependencies[0]!;
  for (const change of [
    { page: "<html>" }, { expansion: "https://invalid/" }, { version: 1.5 },
    { parameters: [length, length] }, { parameters: [{ ...length, kind: "html" }] },
    { parameters: [{ ...length, default: 200 }] }, { parameters: [{ ...length, min: 2.5, kind: "count" }] },
    { parameters: [{ id: "lip", kind: "toggle", default: 1 }] }, { parameters: [{ id: "custom" }] },
    { dependencies: [] }, { dependencies: [base, base] }, { dependencies: [{ ...base, toleranceMm: 0 }] },
    { dependencies: [{ ...base, inputs: [base.output] },
      { ...declaration.dependencies[1], inputs: [{ id: "base", representation: "other" }] }] },
    { expansion: [steps[0], { outputId: "base", parameters: { x: { parameter: "missing" } } }] },
  ]) expect(await discover(JSON.stringify({ ...declaration, ...change }))).toEqual({ ok: false, reason: "invalid-declaration" });
  expect(await discover("{")).toEqual({ ok: false, reason: "invalid-declaration" });
  expect(await discover("é".repeat(33000))).toEqual({ ok: false, reason: "limit" });
  expect(await discover(JSON.stringify({ ...declaration, protocol: 2 }))).toEqual({ ok: false, reason: "unsupported" });
});

test("reject edits, unavailable pins and incompatible signatures before dispatch", async () => {
  const selected = await selection();
  let current: Selection | undefined = selected;
  let calls = 0;
  const client = new Generator(() => current, limits, async job => { calls++; return reply(job); });
  expect(await client.preview("?", values)).toEqual({ ok: false, reason: "invalid-declaration" });
  expect(await client.preview(json, { ...values, width: NaN, tilt: 91, cells: 2.5, lip: 1 })).toEqual({
    ok: false, reason: "invalid-parameter", fields: ["width", "tilt", "cells", "lip"],
  });
  expect(await client.preview(json, { ...values, width: "a + 3" } as never)).toMatchObject({ fields: ["width"] });
  expect(await client.preview(json, { ...values, extra: 1 })).toEqual({ ok: false, reason: "invalid-input" });
  expect(await client.preview(json, {})).toMatchObject({ reason: "invalid-parameter" });
  expect(await client.preview(`${json} `, values)).toEqual({ ok: false, reason: "unavailable" });
  expect(await new Generator(() => current, limits).preview(json, values)).toMatchObject({ reason: "unavailable" });
  for (const change of [{ version: 2 }, { inputs: ["solid"] }, { outputs: ["solid"] }, { operation: "other" }]) {
    current = { ...selected, provider: { pins, operations: [{ ...provider.operations[0]!, ...change }] } };
    expect(await client.preview(json, values)).toEqual({ ok: false, reason: "unsupported" });
  }
  current = { ...selected, pin: { ...selected.pin, version: 3 } };
  expect(await client.preview(json, values)).toEqual({ ok: false, reason: "unsupported" });
  current = { ...selected, pin: { ...selected.pin, buildSha256: "latest" } };
  expect(await client.preview(json, values)).toEqual({ ok: false, reason: "unavailable" });
  current = undefined;
  expect(await client.preview(json, values)).toEqual({ ok: false, reason: "unavailable" });
  expect(calls).toBe(0);
});

test("bind external inputs by occurrence, not source array position, and reject omissions before execution", async () => {
  const inputs = ["stock", "tool"].map(id => ({ id, representation: "solid" }));
  const sources = inputs.map((port): Source => ({
    ...port, space: "design", units: "mm", sha256: pins.engine, bytes: 1, references: [],
  }));
  const text = JSON.stringify({ ...declaration, dependencies: declaration.dependencies.map(d => ({ ...d, inputs })) });
  const selected = await selection(text);
  const current = { ...selected, provider: { pins, operations: [{ ...operation, inputs: ["solid", "solid"], outputs: ["panel"] }] } };
  let count = 0;
  const client = new Generator(() => current, limits, async job => { count++; return reply(job); });
  for (const bad of [[], [...sources, { ...sources[0], id: "extra" }], [sources[0], sources[0]], [{ ...sources[0], id: "new" }, sources[1]]]) {
    expect(await client.preview(text, values, JSON.stringify(bad))).toEqual({ ok: false, reason: "invalid-input" });
  }
  expect(count).toBe(0);
  const result = success(await client.preview(text, values, JSON.stringify(sources.toReversed())));
  expect(result.recipes.map(recipe => recipe.inputs)).toEqual([sources, sources]);
});

test("reordered output edits preserve IDs, reject renamed, missing and undeclared results without changing adoption", async () => {
  const selected = await selection();
  let answer: unknown;
  const client = new Generator(() => selected, limits, async job => {
    const width = Number(job.values["width"]);
    Object.assign(job.pin, { version: 100 });
    Object.assign(job.values, { width: 0 });
    return reply(job, answer ?? [
      { outputId: "cover", parameters: { width: width + 2 } },
      { outputId: "base", parameters: { width } },
    ]);
  });
  const adopted = success(await client.preview(json, values));
  expect(adopted.provenance).toMatchObject({ pin: selected.pin, pins, values });
  const edits = { ...values, width: 80 };
  const editing = client.preview(json, edits);
  edits.width = 1;
  const candidate = success(await editing);
  expect(candidate.recipes.map(r => [r.outputs[0]!.id, r.parameters["width"]])).toEqual([["base", 80], ["cover", 82]]);
  for (answer of [
    [steps[0]], [steps[0], steps[0]], [steps[0], { ...steps[1], outputId: "renamed" }],
    [steps[0], { ...steps[1], operation: "undeclared" }], [steps[0], { ...steps[1], parameters: { x: "code" } }],
    [steps[0], { ...steps[1], parameters: null }], { invalidCombination: [] },
    { invalidCombination: ["width", "width"] }, { invalidCombination: ["unknown"] },
  ]) expect(await client.preview(json, values)).toEqual({ ok: false, reason: "invalid-result" });
  answer = { invalidCombination: ["width", "cells"] };
  expect(await client.preview(json, values)).toEqual({ ok: false, reason: "invalid-combination", fields: ["width", "cells"] });
  expect(adopted.recipes.map(r => r.parameters["width"])).toEqual([40, 42]);
});

test("in-flight changes to exact package, build, provider or capability discard even valid replies", async () => {
  const selected = await selection();
  let current: Selection | undefined;
  for (const next of [
    undefined, { ...selected, pin: { ...selected.pin, packageSha256: pins.adapter } },
    { ...selected, pin: { ...selected.pin, buildSha256: pins.engine } },
    { ...selected, pin: { ...selected.pin, declarationSha256: pins.extension } },
    { ...selected, provider: { ...provider, pins: { ...pins, adapter: pins.engine } } },
    { ...selected, provider: { pins, operations: [] } },
  ]) {
    current = selected;
    const client = new Generator(() => current, limits, async job => { current = next; return reply(job); });
    const reason = next?.provider.operations.length === 0 ? "unsupported" : "unavailable";
    expect(await client.preview(json, values)).toEqual({ ok: false, reason });
  }
});

test("latest only, including invalid replacements, timeout, cancellation, stale echoes and recovery", async () => {
  const selected = await selection();
  const started = Promise.withResolvers<Job>();
  const late = Promise.withResolvers<Reply>();
  let respond = (job: Job) => { started.resolve(job); return late.promise; };
  const client = new Generator(() => selected, { ...limits, timeoutMs: 100 }, job => respond(job));
  const first = client.preview(json, values);
  const old = await started.promise;
  await client.preview(json, {});
  expect(await first).toEqual({ ok: false, reason: "cancelled" });
  expect(old.signal.aborted).toBe(true);
  late.resolve(reply(old));
  const pending = client.preview(json, values);
  client.cancel();
  expect(await pending).toEqual({ ok: false, reason: "cancelled" });
  expect(await client.preview(json, values)).toEqual({ ok: false, reason: "stale" });
  respond = async job => ({ ...reply(job), requestSha256: old.requestSha256 });
  expect(await client.preview(json, { ...values, width: 80 })).toEqual({ ok: false, reason: "stale" });
  respond = () => new Promise(() => {});
  expect(await client.preview(json, values)).toEqual({ ok: false, reason: "timeout" });
  respond = async () => { throw Error("trap"); };
  expect(await client.preview(json, values)).toEqual({ ok: false, reason: "failed" });
  respond = async job => reply(job);
  expect(success(await client.preview(json, values)).provenance.id).not.toBe(old.id);
});

test("budget both the transport and complete editable recipes", async () => {
  const current = await selection();
  expect(() => new Generator(() => current, { ...limits, timeoutMs: 0 })).toThrow(RangeError);
  const run = (maxSteps: number, maxOutputBytes: number, answer: unknown = steps) =>
    new Generator(() => current, { ...limits, maxSteps, maxOutputBytes }, async job => reply(job, answer)).preview(json, values);
  const refusal = { ok: false, reason: "limit" } as const;
  expect(await run(1, 2048)).toEqual(refusal);
  expect(await run(2, 100)).toEqual(refusal);
  expect(await run(2, 2048, "é".repeat(1100))).toEqual(refusal);
  const ok = success(await run(2, 2048));
  const bytes = ok.recipes.reduce((n, r) => n + JSON.stringify(r).length, 0);
  expect(await run(2, bytes - 1)).toEqual(refusal);
  expect(success(await run(2, bytes)).recipes).toEqual(ok.recipes);
});
