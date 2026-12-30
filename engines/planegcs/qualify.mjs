import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { evidenceFailures } from "@prism3d/cad/qualification";
import { bracket, original, incompatible, edited } from "./bracket.mjs";
import { cases } from "./cases.mjs";
import { checkCase, nativeResults, packedConsumer } from "./consumer.mjs";
import { dimensions, measureBracket, toleranceMm, unchanged } from "./measure.mjs";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const file = name => readFileSync(new URL(name, import.meta.url), "utf8");
const build = JSON.parse(file("./build.json"));
const limit = 1024 ** 3;

function locked(name) {
  const lines = file("./artifacts.sha256").split("\n").filter(line => line.endsWith(`  ${name}`));
  assert.equal(lines.length, 1);
  return lines[0].split("  ")[0];
}

function criteria() {
  const target = {
    sourceCommit: "07df2a56ec4bf64638c790ea538104b53dde9eb4",
    capability: "sketch.solve/1/bracket", license: "LGPL-2.0-or-later AND MPL-2.0 AND BSL-1.0",
    platform: "linux-arm64/wasm32-serial", browser: "Chromium 161.0.8219.4",
    fixtureSha256: "0af35a9a28a84b1d6adbbfc8973e29cf5775bf184435b2f9dade8c7a6422d51c",
    nativeSha256: locked("solver"), wasmSha256: locked("solver.wasm"),
  };
  const measurements = Object.fromEntries(Object.entries(dimensions(48, 8)).map(([name, expected]) =>
    [name, { expected, tolerance: toleranceMm }]));
  return { target, measurements, inputBytes: 883, maxOutputBytes: 8192, maxElapsedMs: 10000, maxResidentBytes: limit };
}

function peak() {
  const read = name => Number(readFileSync(`/sys/fs/cgroup/memory.${name}`, "utf8"));
  assert.equal(read("max"), limit);
  assert.equal(read("swap.max"), 0);
  return { method: "isolated-no-swap-cgroup-peak", bytes: read("peak") };
}

function recovery({ cold, limit, cancelled, withdrawn, revoked, retry }) {
  assert.deepEqual(limit, { result: { ok: false, reason: "limit" }, opened: 1 });
  assert.deepEqual(cancelled, { result: { ok: false, reason: "cancelled" }, opened: 2 });
  assert.deepEqual(withdrawn, { result: { ok: false, reason: "withdrawn" }, opened: 3 });
  assert.deepEqual(revoked, withdrawn);
  assert.equal(cold.opened, 1);
  assert.equal(retry.opened, 1);
  assert.equal(retry.outputSha256, cold.outputSha256);
  assert.equal(retry.recipeSha256, cold.recipeSha256);
  assert.equal(retry.sourceSha256, cold.sourceSha256);
  assert.deepEqual(retry.result, cold.result);
  return {
    cancelled: cancelled.result.reason === "cancelled", refusedOverBudget: limit.result.reason === "limit",
    retried: retry.result.ok, withdrawn: withdrawn.result.reason === "withdrawn",
  };
}

function verifyReferences(native, run, before, refusal, after) {
  const check = (example, result) => checkCase(example, native[cases.indexOf(example)], result);
  check(original, before);
  check(incompatible, refusal);
  check(edited, after);
  check(edited, run.cold.result);
  assert.deepEqual(after, run.cold.result);
  const reference = measureBracket(before.solution);
  assert.equal(reference.topologyValid, true);
  for (const [key, expected] of Object.entries(dimensions(40, 6))) {
    assert.ok(Math.abs(reference.measurements[key] - expected) <= toleranceMm);
  }
  const editedNative = native[cases.indexOf(edited)];
  const { points, radii } = run.cold.result.solution;
  const coordinates = [...points.flatMap(([, x, y]) => [x, y]), radii[0][1]];
  const nativeDeltaMm = Math.max(...coordinates.map((value, i) => Math.abs(value - editedNative.values[i])));
  return { prior: reference.measurements, nativeDeltaMm };
}

export async function qualify(browser, wasm, bytes) {
  const expected = criteria();
  const native = nativeResults(bytes);
  const { page, pins, evaluate } = await packedConsumer(browser, wasm);
  const run = await page.evaluate(async ({ pins, sketch, parameters }) =>
    (await import("/sketch.js")).recovery(pins, sketch, parameters),
  { pins, sketch: bracket, parameters: edited.parameters });
  const before = await evaluate(original);
  const refusal = await evaluate(incompatible);
  const after = await evaluate(edited);
  const { prior, nativeDeltaMm } = verifyReferences(native, run, before, refusal, after);
  const { inputBytes, outputBytes, elapsedMs, recipeSha256, outputSha256, sourceSha256 } = run.cold;
  assert.equal(sourceSha256, hash(JSON.stringify(bracket)));
  const target = {
    ...expected.target, sourceCommit: build.sourceCommit, wasmSha256: hash(wasm), browser: `Chromium ${browser.version()}`,
    platform: `${process.platform}-${process.arch}/wasm32-serial`,
    fixtureSha256: hash(JSON.stringify({ sketch: bracket, parameters: edited.parameters })),
  };
  const observation = {
    target, inputBytes, outputBytes, elapsedMs, memory: peak(), recovery: recovery(run),
    ...measureBracket(run.cold.result.solution), unchangedRegions: unchanged(before.solution, after.solution),
    nativeAgreement: nativeDeltaMm <= toleranceMm,
  };
  const gaps = evidenceFailures(expected, observation);
  const wrong = { ...expected, measurements: { ...expected.measurements, axisX: { expected: 35, tolerance: toleranceMm } } };
  console.log(JSON.stringify({
    kind: "sketch-bracket", criteria: expected, observation, prior, nativeDeltaMm, conflict: refusal.references,
    build, pins, sourceSha256, recipeSha256, outputSha256, nativeResultSha256: hash(bytes),
    inputLockSha256: hash(file("./inputs.sha256")), buildScriptSha256: hash(file("./build.sh")), gaps,
  }));
  assert.deepEqual(gaps, []);
  assert.deepEqual(evidenceFailures(wrong, observation), ["measurements.axisX"]);
}
