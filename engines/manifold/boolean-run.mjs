import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { evidenceFailures } from "@prism3d/cad/qualification";
import { checkTopology, readMesh, signedVolume } from "../../packages/qualification/mesh.ts";
import { boundaryCases, cases } from "./cases.mjs";
import { consumer, evaluate } from "./consumer.mjs";
import { checkedBytes, lockedDigest, peakMemory } from "./verify.mjs";
import { checkRecessFeet } from "./recess-foot.mjs";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const asset = name => readFileSync(`target/manifold/${name}`);
const wasm = checkedBytes("boolean.wasm", asset("boolean.wasm"));
const sourceCommit = readFileSync(new URL("./upstream.commit", import.meta.url), "utf8").trim();
const worker = asset("boolean-worker.js");
const caller = asset("boolean.js");
const pins = {
  engine: hash(wasm),
  adapter: hash(worker),
  extension: hash(Buffer.concat([caller, worker, wasm])), // fixture bundle, not a grant
};

function nativeResults() {
  const bytes = checkedBytes("native.results", asset("native.results"));
  const errors = ["invalid-mesh", "disjoint", "contact-only", "empty-result", "disconnected-result"];
  let offset = 0;
  const results = [...cases, ...boundaryCases].map(test => {
    const size = bytes.readInt32LE(offset);
    offset += 4;
    if (test.reason) {
      assert.equal(errors[-size - 1], test.reason);
      return { test };
    }
    assert.ok(size > 0 && size <= bytes.length - offset);
    offset += size;
    return { test, native: bytes.subarray(offset - size, offset) };
  });
  assert.equal(offset, bytes.length);
  return results;
}

function closedBody(bytes, expectedEuler = 2) {
  const { points, indices } = readMesh(bytes, 262144);
  assert.equal(checkTopology(points.length, indices), expectedEuler);
  let volumeMm3 = 0;
  for (let i = 0; i < indices.length; i += 3) {
    volumeMm3 += signedVolume(points[indices[i]], points[indices[i + 1]], points[indices[i + 2]]);
  }
  return { points, volumeMm3 };
}

function near(value, expected, tolerance = 0.0001) {
  assert.ok(Math.abs(value - expected) <= tolerance, `Expected ${expected} ± ${tolerance}, got ${value}`);
}

function checkTool(tool) {
  assert.equal(tool.samples, 48);
  assert.equal(tool.inferredFaces, 16);
  assert.equal(tool.sparse, "hole");
  assert.equal(tool.unchanged, true);
  assert.equal(tool.sourceErrorMm, null);
  near(tool.scale, 1.25);
  near(tool.observedRadiusMm, 5.02);
  near(tool.residualMm, 0.02);
  assert.equal(tool.gaugeRadiusMm, 5.0625);
  assert.equal(tool.cutterRadiusMm, 5.3125);
  assert.equal(tool.depthMm, 1.5);
}

function checkBin({ pitchMm, wallMm, lipInsetMm, magnetsMm }) {
  near(pitchMm, 42);
  near(wallMm, 3);
  near(lipInsetMm, 0.5);
  assert.equal(magnetsMm.length, 4);
  magnetsMm.forEach(depth => near(depth, 2.3));
}

function checkFit({ original, result, floor, clearanceLowerMm, removedMm3 }, tool) {
  checkBin(original);
  checkBin(result);
  for (const [i, section] of original.unaffected.entries()) {
    assert.equal(result.unaffected[i].length, section.length);
    section.forEach((value, j) => near(result.unaffected[i][j], value));
  }
  assert.equal(floor.length, 2);
  near(floor[0], 0);
  near(floor[1], 5.5);
  assert.ok(clearanceLowerMm > 0.2 && clearanceLowerMm <= 0.25);
  near(removedMm3, 2 * Math.SQRT2 * tool.cutterRadiusMm ** 2 * tool.depthMm, 0.001);
}

async function cutOrganizer(page, stock, cutter, gauge, tool) {
  assert.equal(stock.id, "bin");
  assert.equal(hash(stock.bytes), stock.sha256);
  const example = { operation: "difference", stockId: stock.id, part: stock.bytes, tool: cutter };
  const cut = await evaluate(page, example, pins, "manifold");
  const checked = await page.evaluate(async ({ stock, result, gauge, columns }) =>
    (await import("/organizer.js")).inspectRecess(new Uint8Array(stock), new Uint8Array(result), new Uint8Array(gauge), columns),
  { stock: stock.bytes, result: cut.bytes, gauge, columns: stock.columns });
  checkFit(checked, tool);
  const feet = checkRecessFeet(stock.bytes, cut.bytes);
  assert.equal(hash(stock.bytes), stock.sha256);
  const wrong = { ...pins, engine: "0".repeat(64) };
  await evaluate(page, { ...example, reason: "unavailable" }, wrong, "manifold");
  return { id: stock.id, columns: stock.columns, stockSha256: stock.sha256, cutSha256: hash(Buffer.from(cut.bytes)),
    size: stock.size, elapsedMs: cut.elapsedMs, feet, ...checked };
}

// A separate measured consumer check, not a change to the locked native reference.
async function recess(page) {
  await page.route("https://boolean.invalid/organizer.js", route => route.fulfill({
    contentType: "text/javascript", body: asset("organizer.js"),
  }));
  const { stocks, cutter, gauge, report } = await page.evaluate(async () => (await import("/organizer.js")).recessInputs());
  checkTool(report);
  assert.notEqual(stocks[0].sha256, stocks[1].sha256);
  assert.deepEqual(stocks.map(stock => stock.columns), [3, 2]);
  assert.deepEqual(stocks.map(stock => stock.size), [[125.5, 83.5, 29], [83.5, 83.5, 29]]);
  const cutterSha256 = hash(cutter);
  const controls = [];
  for (const stock of stocks) {
    controls.push(await cutOrganizer(page, stock, cutter, gauge, report));
    assert.equal(hash(cutter), cutterSha256);
  }
  console.log(JSON.stringify({ kind: "measured-organizer-recess", pins, tool: report, cutterSha256, controls }));
}

function inspect(bytes, test) {
  const { points, volumeMm3 } = closedBody(bytes, test.euler);
  const axes = [0, 1, 2].map(axis => points.map(p => p[axis]));
  const bounds = [...axes.map(a => Math.min(...a)), ...axes.map(a => Math.max(...a))];
  const boundsErrorMm = Math.max(...bounds.map((value, i) => Math.abs(value - test.bounds[i])));
  checkCorners(points, test);
  return { volumeMm3, boundsErrorMm };
}

function checkCorners(points, test) {
  // The far clipped corner is outside the tool. Intersection retains the
  // two corners of the tool's inner edge instead.
  const retained = test.euler !== undefined ? [[0, 0], [4, 4]]
    : test.operation === "intersection" ? [[1, 1], [1, 2]] : [[4, 2], [3, 3]];
  for (const [x, y] of retained) {
    for (const z of [0, test.euler !== undefined ? 4 : 2]) {
      assert.ok(points.some(p => p[0] === x && p[1] === y && p[2] === z));
    }
  }
}

async function report(test, native, result, browser) {
  const output = Buffer.from(result.bytes);
  const target = {
    sourceCommit,
    license: "Apache-2.0 AND MIT AND Zlib", capability: `mesh.${test.operation}/1`,
    fixtureSha256: hash(Buffer.concat([test.part, test.local.bytes, Buffer.from(JSON.stringify(test.local.placement))])),
    nativeSha256: lockedDigest("boolean"), wasmSha256: lockedDigest("boolean.wasm"),
    platform: "linux-arm64/wasm32-serial", browser: "Chromium 161.0.8219.4",
  };
  const criteria = {
    target, inputBytes: test.part.length + test.local.bytes.length,
    maxOutputBytes: 262144, maxElapsedMs: 10000, maxResidentBytes: 1024 ** 3,
    measurements: {
      volumeMm3: { expected: test.volume, tolerance: 0.001 },
      boundsErrorMm: { expected: 0, tolerance: 0.0001 },
    },
  };
  const observation = {
    target: { ...target, browser, platform: `${process.platform}-${process.arch}/wasm32-serial`, wasmSha256: pins.engine },
    inputBytes: criteria.inputBytes, outputBytes: output.length, elapsedMs: result.elapsedMs,
    measurements: inspect(output, test), memory: await peakMemory(criteria.maxResidentBytes),
    nativeAgreement: output.equals(native), topologyValid: true, unchangedRegions: true,
    recovery: result.recovery,
  };
  const gaps = evidenceFailures(criteria, observation);
  console.log(JSON.stringify({ kind: "boolean-fixture", pins, criteria, observation, reference: inspect(native, test), gaps }));
  assert.deepEqual(gaps, []);
}

async function nativeCases(browser, operation) {
  const batch = nativeResults().filter(({ test }) => test.operation === operation);
  const positive = batch.filter(entry => entry.native && entry.test.local);
  assert.equal(positive.length, 1);
  const [primary] = positive;
  const page = await consumer(browser, { caller, worker, wasm });
  for (const entry of batch.filter(item => item.native && !item.test.local)) {
    const actual = await evaluate(page, entry.test, pins, "manifold");
    const bytes = Buffer.from(actual.bytes);
    assert.ok(bytes.equals(entry.native));
    const { volumeMm3, boundsErrorMm } = inspect(bytes, entry.test);
    assert.ok(Math.abs(volumeMm3 - entry.test.volume) < 0.001 && boundsErrorMm < 0.0001);
    console.log("Connected cut", { volumeMm3, euler: entry.test.euler });
  }
  for (const { test: control } of batch.filter(entry => !entry.native)) {
    const refusal = await evaluate(page, control, pins, "manifold");
    console.log(control.operation, refusal.reason);
  }
  const result = await evaluate(page, primary.test, pins, "manifold");
  if (operation === "difference") await recess(page);
  return { primary, result };
}

const operation = process.argv[2];
const browser = await chromium.launch();
let verification;
try {
  if (operation === "--recess-only") await recess(await consumer(browser, { caller, worker, wasm }));
  else verification = await nativeCases(browser, operation);
} finally {
  await browser.close();
}
if (verification) {
  const { primary, result } = verification;
  await report(primary.test, primary.native, result, `Chromium ${browser.version()}`);
}
