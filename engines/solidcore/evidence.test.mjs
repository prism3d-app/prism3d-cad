import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { qualify } from "./evidence.mjs";

// Synthetic evidence exercises the gate only. Nothing here is a browser report.
const hash = data => createHash("sha256").update(data).digest("hex");
const pins = { engine: "a".repeat(64), adapter: "b".repeat(64), extension: "c".repeat(64) };
const build = {
  sourceCommit: "d0a8d1b8b9280508fd341c7041ddeb98c770273d",
  lockedNative: "d".repeat(64), nativeSha256: "d".repeat(64), lockedWasm: pins.engine,
  license: "Apache-2.0 AND MIT AND Zlib AND Unicode-3.0",
};
const memory = { method: "isolated-no-swap-cgroup-peak", bytes: 1024 ** 3 };
const recovery = { stopped: { reason: "cancelled" }, timedOut: { reason: "timeout" }, refused: { reason: "limit" } };
const run = {
  pins, browser: "Chromium 161.0.8219.4", platform: "linux-arm64/wasm32",
  results: { preserved: true, bracketRecovery: recovery, holeRecovery: recovery },
};
const representation = "solid.solidcore.binary.v1";
const bore = { centerXMm: 28, centerYMm: 12, radiusMm: 3, depthMm: 4 };
const recipe = {
  protocol: 1, pins, operation: "solid.bracket", version: 1, toleranceMm: 0.001,
  parameters: { ...bore, lengthMm: 40, widthMm: 24, heightMm: 20, thicknessMm: 4 },
  inputs: [], outputs: [{ id: "bracket", representation }],
};
const binary = Buffer.from("fixture");
const result = { recipe, recipeSha256: hash(JSON.stringify(recipe)), bytes: binary.length, sha256: hash(binary), elapsedMs: 8 };
const native = {
  bytes: binary,
  measurements: { x: 28, y: 12, length: 40, width: 24, height: 20, radius: 3, depth: 4, floor: 0, faces: 9, volumeMm3: 5262.902664 },
};

test("bind the receipt to the named bracket, its datum, exact engine and full resource evidence", () => {
  expect(qualify("bracket-40-4", result, run, build, native, memory).gaps).toEqual([]);
  for (const [change, gap] of [
    [s => { s.result.recipe.parameters.centerXMm++; }, "target.fixtureSha256"],
    [s => { s.result.recipe.outputs[0].id = "tool"; }, "target.fixtureSha256"],
    [s => { s.result.recipe.toleranceMm = 0.1; }, "recipe"],
    [s => { s.result.recipeSha256 = "0".repeat(64); }, "recipeSha256"],
    [s => { s.run.pins.adapter = "e".repeat(64); }, "pins.adapter"],
    [s => { s.build.nativeSha256 = "0".repeat(64); }, "target.nativeSha256"],
    [s => { s.native.bytes[0]++; }, "nativeAgreement"],
    [s => { s.native.measurements.x -= 0.1; }, "measurements.x"],
    [s => { s.native.measurements.floor = 2; }, "measurements.floor"],
    [s => { s.native.measurements.faces++; }, "topologyValid"],
    [s => { s.memory = null; }, "memory"],
    [s => { s.run.platform = "linux-x64/wasm32"; }, "target.platform"],
    [s => { s.run.results.bracketRecovery.stopped.reason = "failed"; }, "recovery.cancelled"],
    [s => { s.run.results.bracketRecovery.timedOut.reason = "cancelled"; }, "recovery.timeout"],
    [s => { s.run.results.preserved = false; }, "unchangedRegions"],
  ]) {
    const sample = { result: structuredClone(result), run: structuredClone(run), build: { ...build },
      native: structuredClone(native), memory };
    change(sample);
    expect(qualify("bracket-40-4", sample.result, sample.run, sample.build, sample.native, sample.memory).gaps).toContain(gap);
  }
});

test("a stock edit needs its own recovery, source bytes and top selection", () => {
  const source = { id: "stock", representation, references: ["stock/top"], bytes: 13374, space: "design", units: "mm",
    sha256: "0d7e5c737d3aa21e96909a5f2a684713647601cb145234a7ebb70fbf659e663b" };
  const hole = { ...recipe, operation: "solid.holes", inputs: [source], outputs: [{ id: "stock", representation }],
    parameters: { ...bore, count: 1, pitchMm: 0 } };
  const readback = { ...native, measurements: { ...native.measurements, faces: 8, floor: 16, volumeMm3: 19086.902664 } };
  const report = () => qualify("hole", { ...result, recipe: hole, recipeSha256: hash(JSON.stringify(hole)) },
    run, build, readback, memory);
  expect(report().gaps).toEqual([]);
  source.references[0] = "other";
  expect(report().gaps).toContain("target.fixtureSha256");
});
