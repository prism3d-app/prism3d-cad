import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { checkedBytes, peakMemory } from "../manifold/verify.mjs";
import { checkComposition } from "./verify.mjs";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const asset = name => readFileSync(`target/hybrid/${name}`);
const archive = name => readFileSync(`target/occt-package/${name}`);
const worker = asset("boolean-worker.js");
const caller = asset("hybrid.js");
const wasm = checkedBytes("boolean.wasm", asset("boolean.wasm"));
const solidWorker = readFileSync(new URL("../occt/adapter-worker.mjs", import.meta.url));
const pins = {
  solid: {
    engine: hash(archive("package/dist/occt-wasm.wasm")),
    adapter: hash(Buffer.concat([caller, solidWorker])),
    extension: hash(archive("occt-wasm.tgz")),
  },
  mesh: { engine: hash(wasm), adapter: hash(worker), extension: hash(Buffer.concat([caller, worker, wasm])) },
};

async function exercise({ solid, mesh }) {
  const { OcctKernel } = await import("/dist/index.js");
  const { baseSolid, compose } = await import("/occt.js");
  const { data } = await baseSolid(solid);
  const wasm = await (await fetch("/dist/occt-wasm.wasm")).arrayBuffer();
  const kernel = await OcctKernel.init({ wasm });
  let tessellation;
  try {
    const shape = kernel.fromBREPBinary(new Uint8Array(await data.arrayBuffer()));
    if (!kernel.isValid(shape) || !kernel.isSolid(shape) || Math.abs(kernel.getVolume(shape) - 2400) > 1e-6) {
      throw Error("Unexpected plinth B-rep");
    }
    tessellation = kernel.tessellate(shape, { linearDeflection: 0.001, relative: false });
  } finally {
    kernel[Symbol.dispose]();
  }
  return compose(mesh, data, tessellation);
}

async function cold(browser) {
  const page = await browser.newPage({ offline: true });
  const origin = "https://hybrid.invalid";
  await page.route(`${origin}/`, route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  for (const name of ["index.js", "types.js", "xcaf-document.js", "png.js", "svg.js", "views.js", "font5x7.js",
    "occt-wasm.js", "occt-wasm.wasm"]) {
    await page.route(`${origin}/dist/${name}`, route => route.fulfill({ path: `target/occt-package/package/dist/${name}` }));
  }
  for (const [name, body] of [["occt.js", caller], ["adapter-worker.mjs", solidWorker],
    ["boolean-worker.js", worker], ["boolean.wasm", wasm]]) {
    const contentType = name.endsWith(".wasm") ? "application/wasm" : "text/javascript";
    await page.route(`${origin}/${name}`, route => route.fulfill({ contentType, body }));
  }
  await page.goto(`${origin}/`);
  const results = await page.evaluate(exercise, pins);
  await page.close();
  return results;
}

const browser = await chromium.launch();
try {
  const isolated = process.argv.includes("--isolated");
  if (isolated) {
    assert.equal(`${process.platform}-${process.arch}`, "linux-arm64");
    assert.equal(browser.version(), "161.0.8219.4");
  }
  const start = performance.now();
  const results = await cold(browser);
  const report = checkComposition(results);
  assert.deepEqual(await cold(browser), results, "cold replay changed inputs, recipes or output bytes");
  const elapsedMs = performance.now() - start;
  assert.ok(elapsedMs < 60000);
  const memory = isolated ? await peakMemory(1024 ** 3) : null;
  if (memory) assert.ok(memory.bytes > 0 && memory.bytes <= 1024 ** 3);
  console.log(JSON.stringify({ kind: "hybrid-composition", pins, browser: browser.version(),
    platform: `${process.platform}-${process.arch}/wasm32`, elapsedMs, memory, coldReplay: true,
    limits: { solidWorkingBytes: 1024 ** 3, meshWorkingBytes: 32 * 1024 ** 2, surfaceMm: 0.001, volumeMm3: 0.001 },
    ...report }));
} finally {
  await browser.close();
}
