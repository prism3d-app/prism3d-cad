import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { inspectBoreFixture } from "@prism3d/cad/qualification";
import { checkedBytes, meshFromProbe } from "./verify.mjs";

const wasm = checkedBytes("probe.wasm", readFileSync("target/manifold/probe.wasm"));
const native = checkedBytes("native.mesh", readFileSync("target/manifold/native.mesh"));
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ offline: true });
  const output = Buffer.from(await page.evaluate(meshFromProbe, new Uint8Array(wasm)));
  for (const [target, bytes] of [["native", native], ["chromium", output]]) {
    const measurements = inspectBoreFixture(bytes);
    console.log(target, measurements);
    assert.deepEqual(measurements.failures, [], `${target} bore outside fixture limits`);
  }
  assert.deepEqual(output, native);
  console.log(`Manifold 4.0.0 build probe: ${native.length} bytes match ARM64 in Chromium ${browser.version()}`);
} finally {
  await browser.close();
}
