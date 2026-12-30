import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { evidenceFailures, inspectBoreFixture } from "@prism3d/cad/qualification";
import { boreCriteria } from "../../packages/qualification/bore.ts";
import { checkedBytes, lockedDigest, meshFromProbe } from "./verify.mjs";

const wasm = checkedBytes("probe.wasm", readFileSync("target/manifold/probe.wasm"));
const native = checkedBytes("native.mesh", readFileSync("target/manifold/native.mesh"));
const isolated = process.argv.includes("--isolated");
const target = {
  sourceCommit: readFileSync(new URL("./upstream.commit", import.meta.url), "utf8").trim(),
  license: "Apache-2.0 AND MIT AND Zlib",
  capability: "manifold-4.0.0/faceted-bore-probe",
  fixtureSha256: lockedDigest("probe.cpp"),
  nativeSha256: lockedDigest("reference"),
  wasmSha256: lockedDigest("probe.wasm"),
  platform: "linux-arm64/wasm32-serial",
  browser: "Chromium 161.0.8219.4",
};
const criteria = {
  target, measurements: boreCriteria, inputBytes: 0, maxOutputBytes: 16384,
  maxElapsedMs: 30000, maxResidentBytes: 1024 ** 3,
};

function peakMemory() {
  if (!isolated) return null;
  const counter = name => Number(readFileSync(`/sys/fs/cgroup/memory.${name}`, "utf8"));
  assert.equal(counter("swap.max"), 0);
  assert.equal(counter("max"), criteria.maxResidentBytes);
  return { method: "isolated-no-swap-cgroup-peak", bytes: counter("peak") };
}

async function execute() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ offline: true });
    const start = performance.now();
    const output = Buffer.from(await page.evaluate(meshFromProbe, new Uint8Array(wasm)));
    return { output, elapsedMs: performance.now() - start, browser: `Chromium ${browser.version()}` };
  } finally {
    await browser.close();
  }
}

const { output, elapsedMs, browser } = await execute();
const reference = inspectBoreFixture(native);
const { failures, ...measurements } = inspectBoreFixture(output);
const observation = {
  target: {
    ...target, browser, platform: `${process.platform}-${process.arch}/wasm32-serial`,
    fixtureSha256: createHash("sha256").update(readFileSync(new URL("./probe.cpp", import.meta.url))).digest("hex"),
    wasmSha256: createHash("sha256").update(wasm).digest("hex"),
  },
  measurements, elapsedMs, inputBytes: 0, outputBytes: output.length, memory: peakMemory(),
  nativeAgreement: output.equals(native), topologyValid: true, // malformed topology throws above
  unchangedRegions: !failures.includes("surface"),
  recovery: null, // no cancellable adapter in this deliberately fixed probe
};
const gaps = evidenceFailures(criteria, observation);
console.log(JSON.stringify({ kind: "build-probe", criteria, observation, reference, gaps }));
assert.deepEqual(reference.failures, []);
assert.deepEqual(failures, []);
assert.equal(observation.nativeAgreement, true);
if (isolated) {
  // A successful build check must still report the missing production evidence.
  assert.deepEqual(gaps, ["recovery.cancelled", "recovery.refusedOverBudget", "recovery.retried"]);
}
