import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { checkedBytes, peakMemory } from "../manifold/verify.mjs";
import { checkComposition } from "./verify.mjs";
import { checkDense, stored } from "./verify-dense.mjs";
import { checkJoin } from "./verify-join.mjs";
import { checkRotated, comparableRotated } from "./verify-rotated-fit.mjs";
import { checkReuse } from "./verify-reuse.mjs";
import { hybridTiming } from "./verify-timing.mjs";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const asset = name => readFileSync(`target/hybrid/${name}`);
const archive = name => readFileSync(`target/occt-package/${name}`);
const worker = asset("boolean-worker.js");
const caller = asset("hybrid.js");
const denseWorker = asset("hybrid-dense-worker.js");
const denseCaller = asset("hybrid-dense.js");
const joinWorker = asset("hybrid-join-worker.js");
const joinCaller = asset("hybrid-join.js");
const reuseCaller = asset("hybrid-reuse.js");
const wasm = checkedBytes("boolean.wasm", asset("boolean.wasm"));
const solidWorker = readFileSync(new URL("../occt/adapter-worker.mjs", import.meta.url));
const conversion = readFileSync(new URL("./conversion-worker.mjs", import.meta.url));
const curved = readFileSync(new URL("./curved.mjs", import.meta.url));
const pins = {
  solid: {
    engine: hash(archive("package/dist/occt-wasm.wasm")),
    adapter: hash(Buffer.concat([caller, solidWorker])),
    extension: hash(archive("occt-wasm.tgz")),
  },
  converter: {
    engine: hash(archive("package/dist/occt-wasm.wasm")),
    adapter: hash(Buffer.concat([caller, conversion])),
    extension: hash(archive("occt-wasm.tgz")),
  },
  validator: hash(Buffer.concat([caller, curved])),
  mesh: { engine: hash(wasm), adapter: hash(worker), extension: hash(Buffer.concat([caller, worker, wasm])) },
  dense: hash(Buffer.concat([denseCaller, denseWorker])),
  joined: hash(Buffer.concat([joinCaller, joinWorker, denseCaller])),
  reuse: hash(Buffer.concat([reuseCaller, joinWorker, denseWorker])),
};

async function exercise({ solid, mesh, converter }) {
  const { exerciseConversion, denseMounts } = await import("/curved.mjs");
  const { baseSolid, compose } = await import("/occt.js");
  const { denseFit } = await import("/hybrid-dense.js");
  const { data } = await baseSolid(solid);
  const { plinth, reports } = await exerciseConversion(converter, data);
  const combined = await compose(mesh, data, plinth);
  return { ...combined, reports, dense: await denseFit(...await denseMounts(converter)) };
}

async function exerciseJoin({ mesh, converter }) {
  const { denseMounts } = await import("/curved.mjs");
  const { denseJoin } = await import("/hybrid-join.js");
  return denseJoin(...await denseMounts(converter), mesh);
}

async function exerciseRotated({ converter }) {
  const { denseMounts } = await import("/curved.mjs");
  const { denseRotated } = await import("/hybrid-dense.js");
  const [mount] = await denseMounts(converter);
  return denseRotated(mount);
}

async function exerciseReuse({ converter, mesh, reuse }) {
  const { measuredMount } = await import("/curved.mjs");
  const { denseReuse } = await import("/hybrid-reuse.js");
  const retained = await measuredMount(converter);
  const cold = await measuredMount(converter);
  const { moduleMs, join, magnets, pin } = await denseReuse(retained.mount, cold.mount, mesh, reuse);
  const { timing, ...joined } = join;
  return { join: joined, magnets, pin, timing: { ...timing, moduleMs,
    coldConversionMs: cold.conversionMs, retainedConversionMs: retained.conversionMs } };
}

async function cold(browser, run) {
  const page = await browser.newPage({ offline: true });
  const origin = "https://hybrid.invalid";
  await page.route(`${origin}/`, route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  for (const name of ["index.js", "types.js", "xcaf-document.js", "png.js", "svg.js", "views.js", "font5x7.js",
    "occt-wasm.js", "occt-wasm.wasm"]) {
    await page.route(`${origin}/dist/${name}`, route => route.fulfill({ path: `target/occt-package/package/dist/${name}` }));
  }
  for (const [name, body] of [["occt.js", caller], ["adapter-worker.mjs", solidWorker],
    ["conversion-worker.mjs", conversion], ["curved.mjs", curved],
    ["hybrid-dense.js", denseCaller], ["hybrid-dense-worker.js", denseWorker],
    ["hybrid-join.js", joinCaller], ["hybrid-join-worker.js", joinWorker],
    ["hybrid-reuse.js", reuseCaller],
    ["boolean-worker.js", worker], ["boolean.wasm", wasm]]) {
    const contentType = name.endsWith(".wasm") ? "application/wasm" : "text/javascript";
    await page.route(`${origin}/${name}`, route => route.fulfill({ contentType, body }));
  }
  await page.goto(`${origin}/`);
  const results = await page.evaluate(run, pins);
  await page.close();
  return results;
}

function rotatedReport({ source, surfaceErrorMm, rotated }) {
  return checkRotated(rotated, stored(source), surfaceErrorMm, stored);
}

function compareReplay(mode, results, replay) {
  if (mode === "reuse") {
    const { timing, ...evidence } = results;
    const { timing: later, ...laterEvidence } = replay;
    assert.deepEqual(laterEvidence, evidence, "cold replay changed reuse outputs or proof");
    return;
  }
  if (mode !== "rotated") {
    assert.deepEqual(replay, results, "cold replay changed inputs, recipes or output bytes");
    return;
  }
  rotatedReport(replay);
  const { rotated, ...source } = results;
  const { rotated: later, ...laterSource } = replay;
  assert.deepEqual(laterSource, source);
  assert.notEqual(later.plans.magnets.mount.conversionId, rotated.plans.magnets.mount.conversionId,
    "expected a fresh conversion invocation");
  assert.deepEqual(comparableRotated(later), comparableRotated(rotated), "cold replay changed rotated fit evidence");
}

function reportFor(mode, results) {
  if (mode === "join") return { kind: "dense-join", joined: checkJoin(results) };
  if (mode === "rotated") return { kind: "dense-rotated", rotated: rotatedReport(results) };
  if (mode === "reuse") return { kind: "dense-reuse", reuse: checkReuse(results) };
  return { kind: "hybrid-composition", ...checkComposition(results), dense: checkDense(results.dense) };
}

const browser = await chromium.launch();
try {
  const isolated = process.argv.includes("--isolated");
  if (isolated) {
    assert.equal(`${process.platform}-${process.arch}`, "linux-arm64");
    assert.equal(browser.version(), "161.0.8219.4");
  }
  const start = performance.now();
  const modes = { join: exerciseJoin, rotated: exerciseRotated, reuse: exerciseReuse, regular: exercise };
  const mode = Object.keys(modes).find(mode => process.argv.includes(`--${mode}`)) ?? "regular";
  const run = modes[mode];
  const results = await cold(browser, run);
  const report = reportFor(mode, results);
  const replay = await cold(browser, run);
  compareReplay(mode, results, replay);
  const timings = mode === "reuse" ? hybridTiming([results, replay]) : undefined;
  const elapsedMs = performance.now() - start;
  assert.ok(elapsedMs < 60000, `cold hybrid replay took ${elapsedMs.toFixed(0)} ms`);
  const memory = isolated ? await peakMemory(1024 ** 3) : null;
  if (memory) {
    assert.ok(memory.bytes > 0 && memory.bytes <= 1024 ** 3);
    assert.doesNotMatch(readFileSync("/sys/fs/cgroup/memory.events", "utf8"), /^oom(?:_kill)? [1-9]/m);
  }
  console.log(JSON.stringify({ pins, browser: browser.version(),
    platform: `${process.platform}-${process.arch}/wasm32`, elapsedMs, memory, coldReplay: true,
    limits: { solidWorkingBytes: 1024 ** 3, meshWorkingBytes: 32 * 1024 ** 2, surfaceMm: 0.001, volumeMm3: 0.001 },
    ...report, ...(timings ? { timings } : {}) }));
} finally {
  await browser.close();
}
