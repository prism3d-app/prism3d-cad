import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { compare } from "./compare.mjs";
import { checkAdapter } from "./consumer.mjs";
import { qualify } from "./qualify.mjs";

const lock = readFileSync(new URL("./artifacts.sha256", import.meta.url), "utf8").split("\n");
function artifact(name) {
  const bytes = readFileSync(`target/planegcs/${name}`);
  const digest = createHash("sha256").update(bytes).digest("hex");
  const entries = lock.filter(line => line.endsWith(`  ${name}`));
  assert.deepEqual(entries, [`${digest}  ${name}`], `Unreviewed ${name}: ${digest}`);
  return bytes;
}

const solver = artifact("solver.wasm");
const results = artifact("solver.bin");
async function conformance(browser) {
  const wasm = artifact("probe.wasm");
  const native = artifact("native.bin");
  const reference = Array.from(new Float64Array(native.buffer, native.byteOffset, native.byteLength / 8));
  const page = await browser.newPage({ offline: true });
  const output = await page.evaluate(async bytes => {
    const module = await WebAssembly.compile(bytes);
    if (WebAssembly.Module.imports(module).length) throw new Error("Unexpected PlaneGCS imports");
    const { memory, _initialize, probe } = new WebAssembly.Instance(module).exports;
    _initialize();
    const offset = probe();
    if (!offset || memory.buffer.byteLength !== 32 * 1024 * 1024) throw new Error("Invalid PlaneGCS probe");
    return Array.from(new Float64Array(memory.buffer, offset, 18));
  }, new Uint8Array(wasm));
  console.log(JSON.stringify({
    kind: "planegcs-build-probe", browser: `Chromium ${browser.version()}`, ...compare(reference, output),
  }));
  await checkAdapter(browser, solver, results);
}

const browser = await chromium.launch();
try {
  if (process.argv.includes("--bracket")) await qualify(browser, solver, results);
  else await conformance(browser);
} finally {
  await browser.close();
}
