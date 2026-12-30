import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { checkedBytes, meshFromProbe } from "./verify.mjs";

const wasm = checkedBytes("probe.wasm", readFileSync("target/manifold/probe.wasm"));
const native = checkedBytes("native.mesh", readFileSync("target/manifold/native.mesh"));
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ offline: true });
  const output = await page.evaluate(meshFromProbe, new Uint8Array(wasm));
  assert.deepEqual(Buffer.from(output), native);
  console.log(`Manifold 4.0.0 build probe: ${native.length} bytes match ARM64 in Chromium ${browser.version()}`);
} finally {
  await browser.close();
}
