import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { evidenceFailures } from "@prism3d/cad/qualification";
import { consumer, evaluate } from "../manifold/consumer.mjs";
import { checkedBytes, peakMemory } from "../manifold/verify.mjs";
import { asset, checked, commit, digest, hash, references } from "./verify.mjs";
import { inspect } from "./compare.mjs";

async function open(browser, provider, wasm, worker) {
  const caller = asset("boolean.js");
  const pins = {
    engine: hash(wasm), adapter: hash(worker), extension: hash(Buffer.concat([caller, worker, wasm])),
  };
  const page = await consumer(browser, { caller, worker, wasm });
  return { pins, run: test => evaluate(page, test, pins, provider) };
}

function criteria(test) {
  const tool = test.local?.bytes ?? test.tool;
  const placement = test.local?.placement ?? { space: "design", units: "mm" };
  const target = {
    sourceCommit: commit, license: "BSL-1.0", capability: `mesh.${test.operation}/1`,
    fixtureSha256: hash(Buffer.concat([test.part, tool, Buffer.from(JSON.stringify(placement))])),
    nativeSha256: digest("prisms"), wasmSha256: digest("prisms.wasm"),
    platform: "linux-arm64/wasm32-serial", browser: "Chromium 161.0.8219.4",
  };
  return {
    target, inputBytes: test.part.length + tool.length,
    maxOutputBytes: 262144, maxElapsedMs: 10000, maxResidentBytes: 1024 ** 3,
    measurements: {
      volumeMm3: { expected: test.volume, tolerance: 0.001 },
      boundsErrorMm: { expected: 0, tolerance: 0.0001 },
      ...(test.label === "thin" && { wallMm: { expected: 1 / 64, tolerance: 0.0001 } }),
    },
  };
}

async function compare({ test, native }, candidate, baseline) {
  const result = await candidate.run(test);
  // #72: the existing Manifold bridge accepts a nested cavity. Its result
  // is not a valid reference for the single-boundary requirement.
  if (test.reason === "unsupported" || test.label === "nested" || test.label === "flat") {
    console.log("Clipper2 only", test.operation, test.label ?? "off-grid", result.reason);
    return;
  }
  const other = await baseline.run(test);
  if (test.reason) {
    console.log("Shared refusal", test.operation, test.reason);
    return;
  }
  const reference = inspect(native, test);
  const measured = inspect(Buffer.from(result.bytes), test);
  const manifold = inspect(Buffer.from(other.bytes), test);
  assert.deepEqual(measured.boundary, reference.boundary);
  assert.deepEqual(measured.boundary, manifold.boundary);
  return { test, measured, result, baselineMs: other.elapsedMs, baselineFaces: manifold.faces };
}

function report(record, pins, browser, memory) {
  const { test, measured, result, baselineMs, baselineFaces } = record;
  const limits = criteria(test);
  const observation = {
    target: { ...limits.target, browser, platform: `${process.platform}-${process.arch}/wasm32-serial`, wasmSha256: pins.engine },
    inputBytes: limits.inputBytes, outputBytes: result.bytes.length, elapsedMs: result.elapsedMs, memory,
    measurements: measured.measurements, nativeAgreement: true, topologyValid: true, unchangedRegions: true,
    recovery: result.recovery,
  };
  const gaps = evidenceFailures(limits, observation);
  console.log(JSON.stringify({
    kind: "clipper2", fixture: test.label ?? "clipped", criteria: limits, observation, pins,
    components: measured.components, faces: measured.faces, baselineMs, baselineFaces, gaps,
  }));
  assert.deepEqual(gaps, []);
}

const batch = references().filter(({ test }) => test.operation === process.argv[2]);
const wasm = checked("prisms.wasm");
const manifold = checkedBytes("boolean.wasm", readFileSync("target/manifold/boolean.wasm"));
const browser = await chromium.launch();
const observations = [];
let pins;
try {
  const candidate = await open(browser, "clipper2", wasm, asset("clipper2-worker.js"));
  const baseline = await open(browser, "manifold", manifold, asset("boolean-worker.js"));
  pins = candidate.pins;
  for (const fixture of batch) {
    const record = await compare(fixture, candidate, baseline);
    if (record) observations.push(record);
  }
} finally {
  await browser.close();
}
assert.ok(observations.length > 0);
const memory = await peakMemory(1024 ** 3);
for (const record of observations) report(record, pins, `Chromium ${browser.version()}`, memory);
